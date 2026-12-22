// Bodies of Request and Response, as Node 22's. `extract` turns a BodyInit into the raw body kept
// in the state (null, a string, bytes, a Blob, a multipart form or a stream) and the Content-Type it
// implies; the readers (text, json, arrayBuffer, blob, bytes, formData) are shared by both classes.
//
// The state lives in a WeakMap so that nothing internal shows up as a property: the public `body`
// is a byte stream built on first access, and bodyUsed follows that stream being read or cancelled,
// or a reader taking the body.
const __fetchState = new WeakMap();
function __fetchOwn(owner, state) {
  __fetchState.set(owner, state);
  __fetchMarkUncloneable(owner);
}
const __isBodyStream = (body) => body != null && typeof body === 'object' && typeof body.getReader === 'function';
const __textType = 'text/plain;charset=UTF-8';
const __formType = 'application/x-www-form-urlencoded;charset=UTF-8';
// A FormData body: the entries at construction, written as multipart when the body is read.
class __FormBody {
  constructor(form) {
    this.entries = [...form.entries()];
    this.boundary = '----formdata-undici-0' + String(Math.floor(Math.random() * 1e11)).padStart(11, '0');
  }
}
const __copyBytes = (view) => new Uint8Array(view.buffer.slice(view.byteOffset, view.byteOffset + view.byteLength));
// How each kind of BodyInit becomes a raw body, tried in this order; the last takes anything.
const __bodyKinds = [
  [(value) => typeof value === 'string', (value) => ({ body: value, type: __textType })],
  [(value) => value instanceof globalThis.URLSearchParams, (value) => ({ body: String(value), type: __formType })],
  [(value) => value instanceof Blob, (value) => ({ body: value, type: value.type || null })],
  [(value) => value instanceof globalThis.FormData, (value) => __extractForm(value)],
  [(value) => value instanceof ArrayBuffer, (value) => ({ body: new Uint8Array(value.slice(0)), type: null })],
  [(value) => ArrayBuffer.isView(value), (value) => ({ body: __copyBytes(value), type: null })],
  [__isBodyStream, (value) => ({ body: value, type: null })],
  [() => true, (value) => ({ body: String(value), type: __textType })],
];
function __extractBody(value) {
  if (value == null) return { body: null, type: null };
  return __bodyKinds.find(([matches]) => matches(value))[1](value);
}
function __extractForm(form) {
  const body = new __FormBody(form);
  return { body, type: 'multipart/form-data; boundary=' + body.boundary };
}
const __concatBytes = (chunks) => {
  const out = new Uint8Array(chunks.reduce((size, chunk) => size + chunk.length, 0));
  let offset = 0;
  for (const chunk of chunks) { out.set(chunk, offset); offset += chunk.length; }
  return out;
};
const __quoteFormName = (name) => String(name).replace(/\n/g, '%0A').replace(/\r/g, '%0D').replace(/"/g, '%22');
async function __formPart(name, value) {
  const encoder = new TextEncoder();
  if (typeof value === 'string') return [encoder.encode(`Content-Disposition: form-data; name="${__quoteFormName(name)}"\r\n\r\n${value.replace(/\r?\n|\r/g, '\r\n')}`)];
  const head = `Content-Disposition: form-data; name="${__quoteFormName(name)}"; filename="${__quoteFormName(value.name)}"\r\nContent-Type: ${value.type || 'application/octet-stream'}\r\n\r\n`;
  return [encoder.encode(head), new Uint8Array(await value.arrayBuffer())];
}
// One chunk per entry and one for the closing delimiter, as Node's stream yields them.
async function __formChunks(form) {
  const encoder = new TextEncoder(), chunks = [];
  for (const [name, value] of form.entries) {
    chunks.push(__concatBytes([encoder.encode(`--${form.boundary}\r\n`), ...await __formPart(name, value), encoder.encode('\r\n')]));
  }
  chunks.push(encoder.encode(`--${form.boundary}--\r\n`));
  return chunks;
}
async function __formBodyBytes(form) {
  return __concatBytes(await __formChunks(form));
}
function __formBodyStream(form) {
  let chunks;
  return new __WebReadableStream({
    type: 'bytes',
    async pull(controller) {
      chunks = chunks || await __formChunks(form);
      controller.enqueue(chunks.shift());
      if (!chunks.length) __webEndStream(controller);
    },
  });
}
// Decode one chunk yielded by a ReadableStream reader: strings are encoded, ArrayBuffers and
// ArrayBufferViews are taken as bytes.
function __chunkBytes(value) {
  if (value == null) return new Uint8Array();
  if (typeof value === 'string') return new TextEncoder().encode(value);
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
}
async function __streamBodyBytes(body) {
  const reader = body.getReader(), chunks = [];
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    chunks.push(__chunkBytes(value));
  }
  return __concatBytes(chunks);
}
function __plainBytes(body) {
  if (body == null) return new Uint8Array();
  if (typeof body === 'string') return new TextEncoder().encode(body);
  if (body instanceof ArrayBuffer) return new Uint8Array(body.slice(0));
  return ArrayBuffer.isView(body) ? __copyBytes(body) : undefined;
}
async function __consumeBodyBytes(body) {
  const plain = __plainBytes(body);
  if (plain) return plain;
  if (body instanceof Blob) return new Uint8Array(await body.arrayBuffer());
  if (body instanceof __FormBody) return __formBodyBytes(body);
  return typeof body.getReader === 'function' ? __streamBodyBytes(body) : new TextEncoder().encode(String(body));
}
function __bodyStreamOf(body) {
  if (__isBodyStream(body)) return body;
  if (body instanceof __FormBody) return __formBodyStream(body);
  return new __WebReadableStream({
    type: 'bytes',
    async pull(controller) {
      const bytes = await __consumeBodyBytes(body);
      if (bytes.length) controller.enqueue(bytes);
      __webEndStream(controller);
    },
  });
}
// A stream of this runtime knows that it was read or cancelled, however that happened (a pipe and a
// loop included). One of a polyfill does not: its first read or cancel marks the body used, and the
// reader a clone's tee takes is left alone.
function __trackBodyStream(state, stream) {
  const getReader = stream.getReader.bind(stream);
  stream.getReader = (...args) => {
    const reader = getReader(...args);
    if (state.cloning) return reader;
    for (const name of ['read', 'cancel']) {
      const method = reader[name].bind(reader);
      reader[name] = (...values) => { state.used = true; return method(...values); };
    }
    return reader;
  };
  const cancel = stream.cancel.bind(stream);
  stream.cancel = (...args) => { if (!stream.locked) state.used = true; return cancel(...args); };
  return stream;
}
// A body taken before its stream was asked for shows up as a locked, disturbed stream.
function __openBodyStream(state) {
  const stream = __bodyStreamOf(state.body);
  if (!state.used) return __webReadableOf(stream) === undefined ? __trackBodyStream(state, stream) : stream;
  if (!stream.locked) stream.getReader();
  return stream;
}
function __ownerBody(owner) {
  const state = __fetchState.get(owner);
  if (state.body == null) return null;
  if (state.stream === undefined) state.stream = __openBodyStream(state);
  return state.stream;
}
const __ownerUsed = (state) => state.used || Boolean(__webReadableOf(state.stream ?? state.body)?.disturbed);
const __ownerUnusable = (state) => __ownerUsed(state) || (state.stream != null && state.stream.locked);
function __ownerTake(owner) {
  const state = __fetchState.get(owner);
  if (state.body == null) return null;
  if (__ownerUnusable(state)) throw new TypeError('Body is unusable');
  state.used = true;
  if (state.stream && state.stream !== state.body && !state.stream.locked) state.stream.getReader();
  return state.body;
}
const __copyBody = (body) => (body instanceof ArrayBuffer ? body.slice(0) : ArrayBuffer.isView(body) ? __copyBytes(body) : body);
// The body for a clone: a tee branch of a stream (the owner keeps the other), else a fresh copy.
function __ownerCloneBody(owner) {
  const state = __fetchState.get(owner);
  if (__ownerUnusable(state)) throw new TypeError('Body is unusable');
  const source = state.stream != null ? state.stream : state.body;
  if (!__isBodyStream(source)) return __copyBody(state.body);
  state.cloning = true;
  try {
    const [kept, copy] = source.tee();
    state.body = kept; state.stream = undefined;
    return copy;
  } finally { state.cloning = false; }
}
// The fields of a body owner that a clone repeats, with the body already split off.
const __cloneBodyFields = (owner) => ({ body: __ownerCloneBody(owner), stream: undefined, used: false, cloning: false });
const __bodyText = async (owner) => new TextDecoder().decode(await __consumeBodyBytes(__ownerTake(owner)));
function __contentTypeOf(owner) {
  return __fetchState.get(owner).headers.get('content-type') || '';
}
// The Content-Type as a Blob's type: a media type without the spaces around its parameters.
const __mimeTypeOf = (type) => (/^[^\s/;]+\/[^\s;]+/.test(type) ? type.replace(/\s*;\s*/g, ';') : '');
function __parseFormBody(text, boundary) {
  const form = new globalThis.FormData();
  const parts = text.split('--' + boundary);
  if (parts.length < 2 || !parts[parts.length - 1].startsWith('--')) throw new TypeError('Failed to parse body as FormData.');
  for (const part of parts.slice(1, -1)) __appendFormPart(form, part);
  return form;
}
const __binaryString = (bytes) => { let out = ''; for (let i = 0; i < bytes.length; i += 8192) out += String.fromCharCode.apply(null, bytes.subarray(i, i + 8192)); return out; };
const __binaryBytes = (text) => Uint8Array.from(text, (char) => char.charCodeAt(0));
const __formParamOf = (header, name) => {
  const match = new RegExp(';\\s*' + name + '="((?:[^"\\\\]|\\\\.)*)"|;\\s*' + name + '=([^;]*)', 'i').exec(header);
  return match ? (match[1] ?? match[2]).trim() : null;
};
const __utf8Of = (text) => new TextDecoder().decode(__binaryBytes(text));
const __unquoteFormName = (value) => __utf8Of(value).replace(/%0A/gi, '\n').replace(/%0D/gi, '\r').replace(/%22/g, '"');
function __formPartHeaders(text) {
  const headers = new Map();
  for (const line of text.split('\r\n')) {
    const colon = line.indexOf(':');
    if (colon > 0) headers.set(line.slice(0, colon).toLowerCase(), line.slice(colon + 1).trim());
  }
  return headers;
}
function __appendFormPart(form, part) {
  const body = part.replace(/^\r\n/, ''), split = body.indexOf('\r\n\r\n');
  if (split < 0 || !body.endsWith('\r\n')) throw new TypeError('Failed to parse body as FormData.');
  const headers = __formPartHeaders(body.slice(0, split)), disposition = headers.get('content-disposition') || '';
  const name = __formParamOf(disposition, 'name'), filename = __formParamOf(disposition, 'filename');
  if (name === null) throw new TypeError('Failed to parse body as FormData.');
  const bytes = __binaryBytes(body.slice(split + 4, -2));
  if (filename === null) form.append(__unquoteFormName(name), new TextDecoder().decode(bytes));
  else form.append(__unquoteFormName(name), new File([bytes], __unquoteFormName(filename), { type: __utf8Of(headers.get('content-type') || 'text/plain') }));
}
async function __readFormData(owner) {
  const type = __contentTypeOf(owner), kind = type.split(';')[0].trim().toLowerCase();
  if (kind !== 'multipart/form-data' && kind !== 'application/x-www-form-urlencoded') throw new TypeError('Content-Type was not one of "multipart/form-data" or "application/x-www-form-urlencoded".');
  const bytes = await __consumeBodyBytes(__ownerTake(owner));
  if (kind === 'application/x-www-form-urlencoded') return __urlEncodedForm(new TextDecoder().decode(bytes));
  const boundary = __formParamOf(';' + type.slice(type.indexOf(';') + 1), 'boundary');
  if (!boundary) throw new TypeError('Failed to parse body as FormData.');
  return __parseFormBody(__binaryString(bytes), boundary);
}
function __urlEncodedForm(text) {
  const form = new globalThis.FormData();
  for (const [name, value] of new globalThis.URLSearchParams(text)) form.append(name, value);
  return form;
}
const __arrayBufferOf = (bytes) => (bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength ? bytes.buffer : bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
// The readers of Request and Response, installed on both prototypes.
const __bodyReaders = {
  text() { return __bodyText(this); },
  async json() { return JSON.parse(await __bodyText(this)); },
  async arrayBuffer() { return __arrayBufferOf(await __consumeBodyBytes(__ownerTake(this))); },
  async bytes() { return __consumeBodyBytes(__ownerTake(this)); },
  async blob() { const bytes = await __consumeBodyBytes(__ownerTake(this)); return new Blob([bytes], { type: __mimeTypeOf(__contentTypeOf(this)) }); },
  formData() { return __readFormData(this); },
};
function __installBodyReaders(Owner) {
  const define = (name, descriptor) => Object.defineProperty(Owner.prototype, name, { enumerable: true, configurable: true, ...descriptor });
  for (const [name, method] of Object.entries(__bodyReaders)) define(name, { value: method, writable: true });
  define('body', { get() { return __ownerBody(this); } });
  define('bodyUsed', { get() { return __ownerUsed(__fetchState.get(this)); } });
}
