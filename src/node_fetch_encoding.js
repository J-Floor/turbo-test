// The content codings of fetch, after undici in Node 24: which decoders a response goes through,
// and the Accept-Encoding a request gets. The headers of the response stay as they were sent.
//
// Cut data gives what could be decoded, as browsers do; only zstd reports it. A corrupt body fails
// the read of the body, not the fetch.
const __fetchMaxCodings = 5;
// By the standard `deflate` is a zlib stream, but some servers send a raw one. The first byte tells
// them apart, and it decides before the native state is made.
class __FetchInflate extends __nodeZlib.Inflate {
  _transform(chunk, encoding, callback) {
    if (this._handle === undefined && (chunk[0] & 0x0f) !== 8) this._zlibMode = __zlibModes.InflateRaw;
    super._transform(chunk, encoding, callback);
  }
}
const __fetchSyncFlush = { flush: 2, finishFlush: 2 };
const __fetchGunzip = () => new __nodeZlib.Gunzip(__fetchSyncFlush);
const __fetchDecoders = new Map([
  ['gzip', __fetchGunzip],
  ['x-gzip', __fetchGunzip],
  ['deflate', () => new __FetchInflate(__fetchSyncFlush)],
  ['br', () => new __nodeZlib.BrotliDecompress({ flush: 1, finishFlush: 1 })],
  ['zstd', () => new __nodeZlib.ZstdDecompress()],
]);
// The decoders in the order the body goes through them: the last coding was applied last. One
// unknown coding leaves the body as it is.
function __fetchDecodersOf(headers) {
  const codings = (headers.get('content-encoding') || '').toLowerCase().split(',').map((coding) => coding.trim());
  if (codings.length > __fetchMaxCodings) throw new Error(`too many content-encodings in response: ${codings.length}, maximum allowed is ${__fetchMaxCodings}`);
  if (!codings.every((coding) => __fetchDecoders.has(coding))) return [];
  return codings.reverse().map((coding) => __fetchDecoders.get(coding)());
}
// The stream to read the body from. The pipeline passes on errors, and backpressure too, so a slow
// reader keeps a large output from being decoded ahead.
function __fetchDecoded(incoming, decoders) {
  return decoders.length ? __pipelineRun([incoming, ...decoders], __streamNoop) : incoming;
}
// A range of an encoded body could not be decoded.
function __fetchAcceptEncoding(headers) {
  const own = headers['accept-encoding'];
  if (headers.range === undefined) return own ?? 'gzip, deflate';
  return own === undefined ? 'identity' : `${own}, identity`;
}
