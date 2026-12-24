// What node:http2 says without a session, from Node's lib/internal/http2/core.js and util.js: the
// constants, and settings in their packed form.
(() => {
const headers = 'accept-encoding accept-language accept-ranges accept access-control-allow-credentials access-control-allow-headers access-control-allow-methods '
  + 'access-control-allow-origin access-control-expose-headers access-control-request-headers access-control-request-method age authorization cache-control connection '
  + 'content-disposition content-encoding content-length content-type cookie date etag forwarded host if-modified-since if-none-match if-range last-modified link location '
  + 'range referer server set-cookie strict-transport-security transfer-encoding te upgrade-insecure-requests upgrade user-agent vary x-content-type-options x-frame-options '
  + 'keep-alive proxy-connection x-xss-protection alt-svc content-security-policy early-data expect-ct origin purpose timing-allow-origin x-forwarded-for priority '
  + 'accept-charset access-control-max-age allow content-language content-location content-md5 content-range dnt expect expires from if-match if-unmodified-since max-forwards '
  + 'prefer proxy-authenticate proxy-authorization refresh retry-after trailer tk via warning www-authenticate http2-settings';
const methods = 'ACL BASELINE-CONTROL BIND CHECKIN CHECKOUT CONNECT COPY DELETE GET HEAD LABEL LINK LOCK MERGE MKACTIVITY MKCALENDAR MKCOL MKREDIRECTREF MKWORKSPACE MOVE OPTIONS '
  + 'ORDERPATCH PATCH POST PRI PROPFIND PROPPATCH PUT REBIND REPORT SEARCH TRACE UNBIND UNCHECKOUT UNLINK UNLOCK UPDATE UPDATEREDIRECTREF VERSION-CONTROL';
const statuses = {
  CONTINUE: 100, SWITCHING_PROTOCOLS: 101, PROCESSING: 102, EARLY_HINTS: 103, OK: 200, CREATED: 201, ACCEPTED: 202, NON_AUTHORITATIVE_INFORMATION: 203, NO_CONTENT: 204,
  RESET_CONTENT: 205, PARTIAL_CONTENT: 206, MULTI_STATUS: 207, ALREADY_REPORTED: 208, IM_USED: 226, MULTIPLE_CHOICES: 300, MOVED_PERMANENTLY: 301, FOUND: 302,
  SEE_OTHER: 303, NOT_MODIFIED: 304, USE_PROXY: 305, TEMPORARY_REDIRECT: 307, PERMANENT_REDIRECT: 308, BAD_REQUEST: 400, UNAUTHORIZED: 401, PAYMENT_REQUIRED: 402,
  FORBIDDEN: 403, NOT_FOUND: 404, METHOD_NOT_ALLOWED: 405, NOT_ACCEPTABLE: 406, PROXY_AUTHENTICATION_REQUIRED: 407, REQUEST_TIMEOUT: 408, CONFLICT: 409, GONE: 410,
  LENGTH_REQUIRED: 411, PRECONDITION_FAILED: 412, PAYLOAD_TOO_LARGE: 413, URI_TOO_LONG: 414, UNSUPPORTED_MEDIA_TYPE: 415, RANGE_NOT_SATISFIABLE: 416,
  EXPECTATION_FAILED: 417, TEAPOT: 418, MISDIRECTED_REQUEST: 421, UNPROCESSABLE_ENTITY: 422, LOCKED: 423, FAILED_DEPENDENCY: 424, TOO_EARLY: 425, UPGRADE_REQUIRED: 426,
  PRECONDITION_REQUIRED: 428, TOO_MANY_REQUESTS: 429, REQUEST_HEADER_FIELDS_TOO_LARGE: 431, UNAVAILABLE_FOR_LEGAL_REASONS: 451, INTERNAL_SERVER_ERROR: 500,
  NOT_IMPLEMENTED: 501, BAD_GATEWAY: 502, SERVICE_UNAVAILABLE: 503, GATEWAY_TIMEOUT: 504, HTTP_VERSION_NOT_SUPPORTED: 505, VARIANT_ALSO_NEGOTIATES: 506,
  INSUFFICIENT_STORAGE: 507, LOOP_DETECTED: 508, BANDWIDTH_LIMIT_EXCEEDED: 509, NOT_EXTENDED: 510, NETWORK_AUTHENTICATION_REQUIRED: 511,
};
const upper = (text) => text.toUpperCase().replaceAll('-', '_');
const constants = {
  NGHTTP2_ERR_FRAME_SIZE_ERROR: -522, NGHTTP2_SESSION_SERVER: 0, NGHTTP2_SESSION_CLIENT: 1, NGHTTP2_STREAM_STATE_IDLE: 1, NGHTTP2_STREAM_STATE_OPEN: 2,
  NGHTTP2_STREAM_STATE_RESERVED_LOCAL: 3, NGHTTP2_STREAM_STATE_RESERVED_REMOTE: 4, NGHTTP2_STREAM_STATE_HALF_CLOSED_LOCAL: 5, NGHTTP2_STREAM_STATE_HALF_CLOSED_REMOTE: 6,
  NGHTTP2_STREAM_STATE_CLOSED: 7, NGHTTP2_FLAG_NONE: 0, NGHTTP2_FLAG_END_STREAM: 1, NGHTTP2_FLAG_END_HEADERS: 4, NGHTTP2_FLAG_ACK: 1, NGHTTP2_FLAG_PADDED: 8,
  NGHTTP2_FLAG_PRIORITY: 32, DEFAULT_SETTINGS_HEADER_TABLE_SIZE: 4096, DEFAULT_SETTINGS_ENABLE_PUSH: 1, DEFAULT_SETTINGS_MAX_CONCURRENT_STREAMS: 4294967295,
  DEFAULT_SETTINGS_INITIAL_WINDOW_SIZE: 65535, DEFAULT_SETTINGS_MAX_FRAME_SIZE: 16384, DEFAULT_SETTINGS_MAX_HEADER_LIST_SIZE: 65535,
  DEFAULT_SETTINGS_ENABLE_CONNECT_PROTOCOL: 0, MAX_MAX_FRAME_SIZE: 16777215, MIN_MAX_FRAME_SIZE: 16384, MAX_INITIAL_WINDOW_SIZE: 2147483647,
  NGHTTP2_SETTINGS_HEADER_TABLE_SIZE: 1, NGHTTP2_SETTINGS_ENABLE_PUSH: 2, NGHTTP2_SETTINGS_MAX_CONCURRENT_STREAMS: 3, NGHTTP2_SETTINGS_INITIAL_WINDOW_SIZE: 4,
  NGHTTP2_SETTINGS_MAX_FRAME_SIZE: 5, NGHTTP2_SETTINGS_MAX_HEADER_LIST_SIZE: 6, NGHTTP2_SETTINGS_ENABLE_CONNECT_PROTOCOL: 8, PADDING_STRATEGY_NONE: 0,
  PADDING_STRATEGY_ALIGNED: 1, PADDING_STRATEGY_MAX: 2, PADDING_STRATEGY_CALLBACK: 1, NGHTTP2_NO_ERROR: 0, NGHTTP2_PROTOCOL_ERROR: 1, NGHTTP2_INTERNAL_ERROR: 2,
  NGHTTP2_FLOW_CONTROL_ERROR: 3, NGHTTP2_SETTINGS_TIMEOUT: 4, NGHTTP2_STREAM_CLOSED: 5, NGHTTP2_FRAME_SIZE_ERROR: 6, NGHTTP2_REFUSED_STREAM: 7, NGHTTP2_CANCEL: 8,
  NGHTTP2_COMPRESSION_ERROR: 9, NGHTTP2_CONNECT_ERROR: 10, NGHTTP2_ENHANCE_YOUR_CALM: 11, NGHTTP2_INADEQUATE_SECURITY: 12, NGHTTP2_HTTP_1_1_REQUIRED: 13,
  NGHTTP2_DEFAULT_WEIGHT: 16,
};
// these are not listed
const hidden = {
  NGHTTP2_HCAT_REQUEST: 0, NGHTTP2_HCAT_RESPONSE: 1, NGHTTP2_HCAT_PUSH_RESPONSE: 2, NGHTTP2_HCAT_HEADERS: 3, NGHTTP2_NV_FLAG_NONE: 0, NGHTTP2_NV_FLAG_NO_INDEX: 1,
  NGHTTP2_ERR_DEFERRED: -508, NGHTTP2_ERR_STREAM_ID_NOT_AVAILABLE: -509, NGHTTP2_ERR_INVALID_ARGUMENT: -501, NGHTTP2_ERR_STREAM_CLOSED: -510, NGHTTP2_ERR_NOMEM: -901,
  STREAM_OPTION_EMPTY_PAYLOAD: 1, STREAM_OPTION_GET_TRAILERS: 2,
};
for (const [name, value] of Object.entries(hidden)) Object.defineProperty(constants, name, { value });
for (const name of ['status', 'method', 'authority', 'scheme', 'path', 'protocol']) constants['HTTP2_HEADER_' + upper(name)] = ':' + name;
for (const name of headers.split(' ')) constants['HTTP2_HEADER_' + upper(name)] = name;
for (const name of methods.split(' ')) constants['HTTP2_METHOD_' + upper(name)] = name;
for (const [name, value] of Object.entries(statuses)) constants['HTTP_STATUS_' + name] = value;

const most = 2 ** 32 - 1;
// a setting's number in the frame, its least and its highest value
const settingRules = {
  headerTableSize: [1, 0, most], enablePush: [2], maxConcurrentStreams: [3, 0, most], initialWindowSize: [4, 0, 2 ** 31 - 1], maxFrameSize: [5, 16384, 2 ** 24 - 1],
  maxHeaderListSize: [6, 0, most], maxHeaderSize: [6, 0, most], enableConnectProtocol: [8],
};
const invalid = (Type, name, value) => __codecError(Type, 'ERR_HTTP2_INVALID_SETTING_VALUE', `Invalid value for setting "${name}": ${value}`);
const wrongType = (name, wanted, value) => __codecError(TypeError, 'ERR_INVALID_ARG_TYPE', `The "${name}" argument must be ${wanted}.${__usageReceived(value)}`);
const outside = (value, least, highest) => typeof value !== 'number' || value < least || value > highest;
function checkSetting(name, value, [, least, highest]) {
  if (value === undefined) return;
  if (least === undefined) { if (typeof value !== 'boolean') throw Object.assign(invalid(TypeError, name, value), { actual: value }); return; }
  if (outside(value, least, highest)) throw Object.assign(invalid(RangeError, name, value), { actual: value, min: least, max: highest });
}
function checkCustom(custom) {
  if (custom === undefined) return;
  if (isNoObject(custom)) throw wrongType('customSettings', 'an instance of Number', custom);
  const entries = Object.entries(custom);
  if (entries.length > 10) throw __codecError(Error, 'ERR_HTTP2_TOO_MANY_CUSTOM_SETTINGS', 'Number of custom settings exceeds MAX_ADDITIONAL_SETTINGS');
  for (const [id, value] of entries) { checkSetting('customSettings:id', Number(id), [0, 0, 65535]); checkSetting('customSettings:value', Number(value), [0, 0, most]); }
}
function checkSettings(settings) {
  checkCustom(settings.customSettings);
  for (const [name, rule] of Object.entries(settingRules)) checkSetting(name, settings[name], rule);
}
function chosenSettings(settings) {
  const found = new Map();
  for (const [name, [id]] of Object.entries(settingRules)) if (settings[name] !== undefined) found.set(id, Number(settings[name]));
  for (const [id, value] of Object.entries(settings.customSettings ?? {})) if (!found.has(Number(id))) found.set(Number(id), value);
  return found;
}
const isNoObject = (value) => value === null || typeof value !== 'object' || Array.isArray(value);
function getPackedSettings(settings = {}) {
  if (isNoObject(settings)) throw wrongType('settings', 'of type object', settings);
  checkSettings(settings);
  const found = chosenSettings(settings), packed = Buffer.alloc(found.size * 6);
  let at = 0;
  for (const [id, value] of found) { packed.writeUInt16BE(id, at); packed.writeUInt32BE(value, at + 2); at += 6; }
  return packed;
}
const settingNames = { 1: ['headerTableSize'], 2: ['enablePush'], 3: ['maxConcurrentStreams'], 4: ['initialWindowSize'], 5: ['maxFrameSize'], 6: ['maxHeaderSize', 'maxHeaderListSize'], 8: ['enableConnectProtocol'] };
function readSetting(settings, id, value) {
  if (!settingNames[id]) { (settings.customSettings ??= {})[id] = value; return; }
  for (const name of settingNames[id]) settings[name] = settingRules[name].length === 1 ? value !== 0 : value;
}
function getUnpackedSettings(buf, options) {
  if (!ArrayBuffer.isView(buf) || buf.length === undefined) throw wrongType('buf', 'an instance of Buffer or TypedArray', buf);
  if (buf.length % 6 !== 0) throw __codecError(RangeError, 'ERR_HTTP2_INVALID_PACKED_SETTINGS_LENGTH', 'Packed settings length must be a multiple of six');
  const settings = {}, bytes = Buffer.from(buf.buffer, buf.byteOffset, buf.byteLength);
  for (let at = 0; at < bytes.length; at += 6) readSetting(settings, bytes.readUInt16BE(at), bytes.readUInt32BE(at + 2));
  if (options?.validate) checkSettings(settings);
  return settings;
}
return { constants, getPackedSettings, getUnpackedSettings };
})()
