// Request, Response and fetch as Node 22's: validation of methods, statuses and URLs, the
// content type a body implies, clone, Response.error()/redirect()/json(), and fetch over http with
// redirects (follow, manual, error), network failures as TypeError('fetch failed') with a cause,
// and immutable headers on what fetch resolves with.
const __requestMethods = ['DELETE', 'GET', 'HEAD', 'OPTIONS', 'POST', 'PUT'];
const __redirectStatuses = [301, 302, 303, 307, 308];
const __requestPlain = { cache: 'default', credentials: 'same-origin', integrity: '', keepalive: false, mode: 'cors', referrer: 'about:client', referrerPolicy: '' };
const __fetchFailed = (cause) => new TypeError('fetch failed', { cause });
function __requestMethod(value) {
  const method = String(value);
  if (!__headerNamePattern.test(method)) throw new TypeError(`'${method}' is not a valid HTTP method.`);
  const upper = method.toUpperCase();
  if (['CONNECT', 'TRACE', 'TRACK'].includes(upper)) throw new TypeError(`'${method}' HTTP method is unsupported.`);
  return __requestMethods.includes(upper) ? upper : method;
}
function __requestRedirect(value) {
  const mode = String(value);
  if (!['follow', 'manual', 'error'].includes(mode)) throw new TypeError(`RequestInit: ${mode} is not an accepted type. Expected one of follow, manual, error.`);
  return mode;
}
function __parseRequestUrl(input) {
  const text = String(input), location = globalThis.location;
  let url;
  try { url = new globalThis.URL(text, location && location.href ? location.href : undefined); }
  catch (cause) { throw new TypeError('Failed to parse URL from ' + text, { cause }); }
  if (url.username || url.password) throw new TypeError('Request cannot be constructed from a URL that includes credentials: ' + text);
  return url.href;
}
// A followed signal gets one abort listener, however many requests follow it. The listener holds
// its followers weakly; each following signal keeps its controller and the signal it follows alive.
const __signalFollowers = new WeakMap();
const __signalSources = new WeakMap();
// Made on first use: a startup snapshot cannot hold one.
let __droppedFollowers;
function __followersOf(upstream) {
  let followers = __signalFollowers.get(upstream);
  if (followers) return followers;
  followers = new Set();
  __signalFollowers.set(upstream, followers);
  upstream.addEventListener('abort', () => { for (const ref of followers) ref.deref()?.abort(upstream.reason); }, { once: true });
  return followers;
}
function __follow(upstream, controller) {
  const followers = __followersOf(upstream), ref = new WeakRef(controller);
  followers.add(ref);
  __droppedFollowers ||= new FinalizationRegistry(([set, dropped]) => set.delete(dropped));
  __droppedFollowers.register(controller, [followers, ref]);
  __signalSources.set(controller.signal, [controller, upstream]);
}
// The signal of a request is its own: it aborts with the signal it was given.
function __followSignal(upstream) {
  const controller = new globalThis.AbortController();
  if (upstream && upstream.aborted) controller.abort(upstream.reason);
  else if (upstream) __follow(upstream, controller);
  return controller.signal;
}
function __requestStateOf(input) {
  const base = { body: null, stream: undefined, used: false, cloning: false, redirect: 'follow', duplex: undefined, signal: undefined, ...__requestPlain };
  if (!(input instanceof globalThis.Request)) return { ...base, url: __parseRequestUrl(input), method: 'GET', headers: new globalThis.Headers() };
  const source = __fetchState.get(input);
  return { ...base, ...source, headers: new globalThis.Headers(source.headers), body: null, stream: undefined, used: false };
}
function __requestOverrides(state, options) {
  if (options.method !== undefined) state.method = __requestMethod(options.method);
  if (options.redirect !== undefined) state.redirect = __requestRedirect(options.redirect);
  if (options.duplex !== undefined) state.duplex = options.duplex;
  for (const key of Object.keys(__requestPlain)) if (options[key] !== undefined) state[key] = options[key];
}
function __requestHeadersAndSignal(state, options) {
  state.signal = __followSignal(options.signal === undefined ? state.signal : options.signal);
  if (options.headers !== undefined) state.headers = new globalThis.Headers(options.headers);
}
// The body of the new request: the init's, else the one the source request hands over.
function __requestBody(state, options, input) {
  if (options.body == null) {
    state.body = input instanceof globalThis.Request ? __ownerTake(input) : null;
    return null;
  }
  const { body, type } = __extractBody(options.body);
  state.body = body;
  return type;
}
// Checked before the body is taken, so a refused request leaves its source's body unused.
function __checkMethodBody(state, options, input) {
  const inherited = input instanceof globalThis.Request ? __fetchState.get(input).body : null;
  if ((options.body ?? inherited) != null && (state.method === 'GET' || state.method === 'HEAD')) throw new TypeError('Request with GET/HEAD method cannot have body.');
}
function __checkBodyDuplex(state, options) {
  if (options.body != null && __isBodyStream(state.body) && state.duplex !== 'half') throw new TypeError('RequestInit: duplex option is required when sending a body.');
}
function __newRequestState(input, init) {
  const options = Object(init == null ? {} : init);
  const state = __requestStateOf(input);
  __requestOverrides(state, options);
  __requestHeadersAndSignal(state, options);
  __checkMethodBody(state, options, input);
  const type = __requestBody(state, options, input);
  __checkBodyDuplex(state, options);
  if (type && !state.headers.has('content-type')) state.headers.append('content-type', type);
  return state;
}
globalThis.Request = class Request {
  constructor(input, init = undefined) {
    const state = __newRequestState(input, init);
    __fetchState.set(this, state);
  }
  get method() { return __fetchState.get(this).method; }
  get url() { return __fetchState.get(this).url; }
  get headers() { return __fetchState.get(this).headers; }
  get signal() { return __fetchState.get(this).signal; }
  get redirect() { return __fetchState.get(this).redirect; }
  get duplex() { return 'half'; }
  get destination() { return ''; }
  clone() {
    const state = __fetchState.get(this), copy = Object.create(globalThis.Request.prototype);
    __fetchState.set(copy, { ...state, ...__cloneBodyFields(this), headers: new globalThis.Headers(state.headers), signal: __followSignal(state.signal) });
    return copy;
  }
};
for (const key of Object.keys(__requestPlain)) Object.defineProperty(globalThis.Request.prototype, key, { get() { return __fetchState.get(this)[key]; }, enumerable: true, configurable: true });
__enumerable(globalThis.Request.prototype, ['method', 'url', 'headers', 'signal', 'redirect', 'duplex', 'destination', 'clone']);
__installBodyReaders(globalThis.Request);
Object.defineProperty(globalThis.Request.prototype, Symbol.toStringTag, { value: 'Request', configurable: true });
const __responseStatus = (init, body) => __ttFetchMockEnabled() ? __ttMockResponseStatus(init, body) : (init && init.status) || 200;
const __responseStatusText = (init) => {
  const text = init && init.statusText !== undefined ? String(init.statusText) : '';
  if (/[^\t\x20-\x7e\x80-\xff]/.test(text)) throw new TypeError('Invalid statusText');
  return text;
};
// A response with one of these statuses has no body; building one with a body is an error.
const __nullBodyStatus = (status) => status === 101 || status === 204 || status === 205 || status === 304;
// The headers of a new response, with the content type its body implies unless one is given.
function __responseHeaders(init, type) {
  const headers = new globalThis.Headers(init == null ? undefined : init.headers);
  if (type && !headers.has('content-type')) headers.append('content-type', type);
  return headers;
}
// A response made without running the constructor's checks: Response.error(), redirect(), clone().
function __responseFrom(fields) {
  const response = Object.create(globalThis.Response.prototype);
  __fetchState.set(response, { body: null, stream: undefined, used: false, cloning: false, status: 200, statusText: '', url: '', type: 'default', redirected: false, ...fields });
  return response;
}
// What fetch learned about a response: where it came from, and that its headers are read-only.
function __responseSeen(response, fields) {
  Object.assign(__fetchState.get(response), fields);
  __headersLock(response.headers);
  return response;
}
globalThis.Response = class Response {
  constructor(body = null, init = undefined) {
    const status = __responseStatus(init, body);
    if (body != null && __nullBodyStatus(status)) throw new TypeError('Response constructor: Invalid response status code ' + status);
    const { body: raw, type } = __extractBody(body);
    const headers = __responseHeaders(init, type);
    __fetchState.set(this, { body: raw, stream: undefined, used: false, cloning: false, status, url: '', type: 'default', redirected: false,
      statusText: __responseStatusText(init), headers });
  }
  get status() { return __fetchState.get(this).status; }
  get statusText() { return __fetchState.get(this).statusText; }
  get ok() { const status = __fetchState.get(this).status; return status >= 200 && status < 300; }
  get headers() { return __fetchState.get(this).headers; }
  get url() { return __fetchState.get(this).url; }
  get type() { return __fetchState.get(this).type; }
  get redirected() { return __fetchState.get(this).redirected; }
  clone() {
    const state = __fetchState.get(this);
    return __responseFrom({ ...state, ...__cloneBodyFields(this), headers: __headersCopy(state.headers) });
  }
  static json(data, init = undefined) {
    const body = JSON.stringify(data);
    if (body === undefined) throw new TypeError('Value is not JSON serializable');
    const response = new globalThis.Response(body, init);
    response.headers.set('content-type', init && init.headers && new globalThis.Headers(init.headers).get('content-type') || 'application/json');
    return response;
  }
  static error() { return __responseSeen(__responseFrom({ status: 0, type: 'error', headers: new globalThis.Headers() }), {}); }
  static redirect(url, status = 302) {
    const code = Number(status), target = __parseRedirectUrl(url);
    if (!__redirectStatuses.includes(code)) throw new RangeError('Invalid status code ' + status);
    return __responseSeen(__responseFrom({ status: code, headers: new globalThis.Headers({ location: target }) }), {});
  }
};
function __parseRedirectUrl(url) {
  try { return new globalThis.URL(String(url)).href; }
  catch (cause) { throw new TypeError('Failed to parse URL from ' + url, { cause }); }
}
// A copy of a Headers with its guard: the headers of a clone of an immutable response are immutable.
function __headersCopy(headers) {
  const copy = new globalThis.Headers(headers);
  return __headerGuards.get(headers) === 'immutable' ? __headersLock(copy) : copy;
}
__enumerable(globalThis.Response.prototype, ['status', 'statusText', 'ok', 'headers', 'url', 'type', 'redirected', 'clone']);
__installBodyReaders(globalThis.Response);
Object.defineProperty(globalThis.Response.prototype, Symbol.toStringTag, { value: 'Response', configurable: true });
function __dataUrlBytes(payload) {
  const bytes = [];
  payload = Array.from(payload);
  for (let i = 0; i < payload.length; i++) {
    if (payload[i] === '%' && /^[0-9a-f]{2}$/i.test(payload.slice(i + 1, i + 3).join(''))) {
      bytes.push(parseInt(payload.slice(i + 1, i + 3).join(''), 16)); i += 2;
    } else bytes.push(...new TextEncoder().encode(payload[i]));
  }
  return new Uint8Array(bytes);
}
function __dataUrlBase64(bytes) {
  const text = new TextDecoder().decode(bytes).replace(/[\t\n\f\r ]/g, '');
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(text) || text.length % 4 === 1) throw new TypeError('fetch failed');
  if (text.includes('=') && text.length % 4 !== 0) throw new TypeError('fetch failed');
  return new Uint8Array(globalThis.__b64decodeToBytes(text));
}
function __dataUrlDecode(url) {
  const raw = url.slice(5).split('#')[0];
  const comma = raw.indexOf(',');
  if (comma < 0) throw new TypeError('fetch failed');
  let type = raw.slice(0, comma).trim();
  const base64 = /;base64$/i.test(type);
  if (base64) type = type.slice(0, -7);
  if (type.startsWith(';')) type = 'text/plain' + type;
  if (!/^[^;/]+\/[^;]+/.test(type)) type = 'text/plain;charset=US-ASCII';
  let bytes = __dataUrlBytes(raw.slice(comma + 1));
  if (base64) bytes = __dataUrlBase64(bytes);
  return [type, bytes];
}
function __dataResponse(url) {
  const [type, bytes] = __dataUrlDecode(url);
  const response = new globalThis.Response(bytes, { headers: { 'content-type': type } });
  return __responseSeen(response, { url, type: 'basic' });
}
function __fetchNonData(url, init) {
  if (url.startsWith('http:') && typeof globalThis.__ttFetchHttp !== 'function' && typeof globalThis.__ttActivateBackend === 'function') globalThis.__ttActivateBackend();
  if (url.startsWith('http:') && typeof globalThis.__ttFetchHttp === 'function') return globalThis.__ttFetchHttp(url, init);
  throw new TypeError('fetch is not supported for this URL in turbo-test env');
}
// An abort can precede a hop, while a body is read or a redirect is dropped: nothing is sent then.
async function __fetchTransport(signal, hop) {
  if (signal.aborted) throw signal.reason;
  try { return await __fetchNonData(hop.url, { method: hop.method, headers: hop.headers, body: hop.bytes, signal }); }
  catch (error) { throw signal.aborted ? signal.reason : __fetchFailed(error); }
}
async function __fetchDiscard(response) {
  if (response.body) await response.body.cancel().catch(() => {});
}
const __redirectLocation = (response) => (__redirectStatuses.includes(response.status) ? response.headers.get('location') : null);
const __sameOrigin = (url, href) => url.origin === new globalThis.URL(href).origin;
const __foreignCredentials = (url, href, mode) => mode === 'cors' && Boolean(url.username || url.password) && !__sameOrigin(url, href);
function __hopTarget(hop, location, mode) {
  let url;
  try { url = new globalThis.URL(location, hop.url); } catch (error) { throw __fetchFailed(error); }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw __fetchFailed(new Error('unknown scheme'));
  if (__foreignCredentials(url, hop.url, mode)) throw __fetchFailed(new Error('cross origin not allowed for request mode "cors"'));
  return url;
}
const __bodyHeaders = ['content-type', 'content-length', 'content-encoding', 'content-language', 'content-location'];
const __originHeaders = ['authorization', 'cookie', 'host', 'proxy-authorization'];
const __becomesGet = (status, method) => (status === 303 ? method !== 'GET' && method !== 'HEAD' : (status === 301 || status === 302) && method === 'POST');
function __withoutHeaders(headers, names) {
  const copy = new globalThis.Headers(headers);
  for (const name of names) copy.delete(name);
  return copy;
}
// The request to repeat at a redirect: 301/302 of a POST and 303 turn into a GET without a body,
// a body of a stream cannot be sent again (a 303 does not need it), and credentials and Host do
// not leave their origin.
function __nextHop(hop, status, url) {
  if (hop.stream && status !== 303) throw __fetchFailed(new Error('expected non-null body source'));
  const next = { ...hop, url: url.href };
  if (__becomesGet(status, hop.method)) Object.assign(next, { method: 'GET', bytes: null, stream: false, headers: __withoutHeaders(hop.headers, __bodyHeaders) });
  if (!__sameOrigin(url, hop.url)) next.headers = __withoutHeaders(next.headers, __originHeaders);
  return next;
}
const __withoutFragment = (href) => { const url = new globalThis.URL(href); url.hash = ''; return url.href; };
async function __fetchHops(state, hop) {
  for (let count = 0; ; count++) {
    const response = await __fetchTransport(state.signal, hop), location = __redirectLocation(response);
    if (location === null || state.redirect === 'manual') return __responseSeen(response, { url: __withoutFragment(hop.url), type: 'basic', redirected: count > 0 });
    await __fetchDiscard(response);
    if (state.redirect === 'error') throw __fetchFailed(new Error('unexpected redirect'));
    if (count >= 20) throw __fetchFailed(new Error('redirect count exceeded'));
    hop = __nextHop(hop, response.status, __hopTarget(hop, location, state.mode));
  }
}
// A stream body is read whole before it is sent: an abort meanwhile cancels the read.
async function __fetchBodyBytes(signal, body) {
  if (!__isBodyStream(body)) return __consumeBodyBytes(body);
  const reader = body.getReader();
  const stop = () => { reader.cancel(signal.reason).catch(() => {}); };
  signal.addEventListener('abort', stop, { once: true });
  try { return await __consumeBodyBytes({ getReader: () => reader }); }
  finally { signal.removeEventListener('abort', stop); }
}
// A fetch in flight holds its signal: nothing else may, and an abort must still reach it.
const __fetchSignals = new Set();
async function __fetchHttp(request) {
  const signal = __fetchState.get(request).signal;
  __fetchSignals.add(signal);
  try { return await __fetchSend(request); }
  finally { __fetchSignals.delete(signal); }
}
async function __fetchSend(request) {
  const state = __fetchState.get(request), body = __ownerTake(request);
  const bytes = body == null ? null : await __fetchBodyBytes(state.signal, body);
  return __fetchHops(state, { url: state.url, method: state.method, headers: state.headers, bytes, stream: __isBodyStream(body) });
}
// The status text of a fetch result is the server's, which the constructor's check does not bind.
Object.defineProperty(globalThis, '__ttSetStatusText', { configurable: true, writable: true, value: (response, text) => { __fetchState.get(response).statusText = text; } });
globalThis.fetch = async function fetch(input, init = undefined) {
  const request = new globalThis.Request(input instanceof globalThis.Request ? input : __parseRequestUrl(__strictUrl(input)), init);
  if (request.signal.aborted) throw request.signal.reason;
  if (request.url.startsWith('data:')) return __dataResponse(request.url);
  return __fetchHttp(request);
};
// fetch takes absolute URLs only: a base such as a DOM location does not apply to it.
function __strictUrl(input) {
  const text = String(input);
  try { new globalThis.URL(text); } catch (cause) { throw new TypeError('Failed to parse URL from ' + text, { cause }); }
  return text;
}
