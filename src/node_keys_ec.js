// The NIST curves of node:crypto (Node 22): names, the DER OpenSSL writes, SEC1, JWK and ECDH.
// An uncompressed point is 04 || x || y. An SPKI is `spki` || point, a PKCS#8
// `pkcs8` || d || `mid` || point, and a SEC1 ECPrivateKey `sec1` || d || `params` || `mid` || point.
const __EC_CURVES = {
  'P-256': {
    node: 'prime256v1', size: 32, mid: 'a144034200',
    spki: '3059301306072a8648ce3d020106082a8648ce3d030107034200',
    pkcs8: '308187020100301306072a8648ce3d020106082a8648ce3d030107046d306b0201010420',
    sec1: '30770201010420', params: 'a00a06082a8648ce3d030107',
  },
  'P-384': {
    node: 'secp384r1', size: 48, mid: 'a164036200',
    spki: '3076301006072a8648ce3d020106052b81040022036200',
    pkcs8: '3081b6020100301006072a8648ce3d020106052b8104002204819e30819b0201010430',
    sec1: '3081a40201010430', params: 'a00706052b81040022',
  },
  'P-521': {
    node: 'secp521r1', size: 66, mid: 'a1818903818600',
    spki: '30819b301006072a8648ce3d020106052b8104002303818600',
    pkcs8: '3081ee020100301006072a8648ce3d020106052b810400230481d63081d30201010442',
    sec1: '3081dc0201010442', params: 'a00706052b81040023',
  },
};
// curves OpenSSL has and turbo-test does not, by the OID's hex
const __EC_MISSING = {
  '2b8104000a': 'secp256k1', '2a8648ce3d030101': 'prime192v1', '2b81040021': 'secp224r1',
  '2b2403030208010107': 'brainpoolP256r1', '2b240303020801010b': 'brainpoolP384r1', '2b240303020801010d': 'brainpoolP512r1',
};
const __EC_OIDS = { '2a8648ce3d030107': 'P-256', '2b81040022': 'P-384', '2b81040023': 'P-521' };
const __EC_NODE_NAMES = { prime256v1: 'P-256', secp384r1: 'P-384', secp521r1: 'P-521' };
function __ecInvalidCurve() {
  throw Object.assign(new TypeError('Invalid EC curve name'), { code: 'ERR_CRYPTO_INVALID_CURVE' });
}
function __ecCheckMissing(name) {
  if (Object.values(__EC_MISSING).includes(name)) __keyUnsupported('EC curve ' + name);
}
// The WebCrypto name of the curve `name`: OpenSSL's names, and with `aliases` the NIST ones too.
function __ecName(name, aliases) {
  if (Object.hasOwn(__EC_NODE_NAMES, name)) return __EC_NODE_NAMES[name];
  if (aliases && Object.hasOwn(__EC_CURVES, name)) return name;
  __ecCheckMissing(name);
  return __ecInvalidCurve();
}
function __derRead(bytes, at) {
  let length = bytes[at + 1];
  let start = at + 2;
  if (length & 0x80) {
    const count = length & 0x7f;
    length = bytes.subarray(start, start + count).reduce((total, byte) => total * 256 + byte, 0);
    start += count;
  }
  return { tag: bytes[at], body: bytes.subarray(start, start + length), end: start + length };
}
function __derChildren(body) {
  const items = [];
  for (let at = 0; at + 1 < body.length; at = items[items.length - 1].end) items.push(__derRead(body, at));
  return items;
}
const __derHex = (item) => (item && item.tag === 6 ? Buffer.from(item.body).toString('hex') : undefined);
// the curve OID of an EC key's PKCS#8 or SPKI AlgorithmIdentifier, or of a SEC1 key's [0]
function __ecOid(der) {
  const outer = __derChildren(__derRead(Buffer.from(der), 0).body);
  const params = outer.find((item) => item.tag === 0xa0);
  if (params) return __derHex(__derChildren(params.body)[0]);
  const algorithm = outer.find((item) => item.tag === 0x30);
  if (!algorithm) return undefined;
  const [kind, curve] = __derChildren(algorithm.body);
  return __derHex(kind) === '2a8648ce3d0201' ? __derHex(curve) : undefined;
}
// refuses a curve that is not offered by its name, before a parser reports something else
function __ecCheckOid(oid) {
  if (oid !== undefined && !Object.hasOwn(__EC_OIDS, oid)) __keyUnsupported('EC curve ' + (__EC_MISSING[oid] || 'with OID ' + oid));
}
// the curve of a canonical PKCS#8 or SPKI
function __ecCurve(der) { return __EC_CURVES[__EC_OIDS[__ecOid(der)]]; }
function __ecDer(curve, point, d) {
  const prefix = Buffer.from(d ? curve.pkcs8 : curve.spki, 'hex');
  return d ? Buffer.concat([prefix, d, Buffer.from(curve.mid, 'hex'), point]) : Buffer.concat([prefix, point]);
}
function __ecPoint(curve, der) { return Buffer.from(der).subarray(der.length - 2 * curve.size - 1); }
function __ecScalar(curve, der) {
  const start = curve.pkcs8.length / 2;
  return Buffer.from(der).subarray(start, start + curve.size);
}
function __ecSec1(der) {
  const curve = __ecCurve(der);
  return Buffer.concat([Buffer.from(curve.sec1, 'hex'), __ecScalar(curve, der), Buffer.from(curve.params + curve.mid, 'hex'), __ecPoint(curve, der)]);
}
function __ecFromSec1(der) {
  __ecCheckOid(__ecOid(der));
  return new Uint8Array(globalThis.__ttEc('sec1', der));
}
function __ecJwk(record) {
  const curve = __ecCurve(record.der);
  const point = __ecPoint(curve, record.der);
  const half = (from) => point.subarray(from, from + curve.size).toString('base64url');
  const crv = __EC_NODE_NAMES[curve.node];
  const jwk = { kty: 'EC', x: half(1), y: half(1 + curve.size), crv };
  if (record.type === 'private') jwk.d = __ecScalar(curve, record.der).toString('base64url');
  return jwk;
}
function __ecInvalidJwk() {
  throw Object.assign(new TypeError('Invalid JWK EC key'), { code: 'ERR_CRYPTO_INVALID_JWK' });
}
function __ecJwkBytes(curve, value, name) {
  __jwkString(value, name);
  const bytes = Buffer.from(value, 'base64');
  if (bytes.length !== curve.size) __ecInvalidJwk();
  return bytes;
}
function __ecDecodeJwk(jwk, context) {
  __jwkString(jwk.crv, 'key.crv');
  __ecCheckMissing(jwk.crv);
  if (!Object.hasOwn(__EC_CURVES, jwk.crv)) __ecInvalidCurve();
  const curve = __EC_CURVES[jwk.crv];
  const point = Buffer.concat([Buffer.from([4]), __ecJwkBytes(curve, jwk.x, 'key.x'), __ecJwkBytes(curve, jwk.y, 'key.y')]);
  const d = context === 'private' ? __ecJwkBytes(curve, jwk.d, 'key.d') : undefined;
  let der;
  try { der = Buffer.from(globalThis.__ttEc(context, __ecDer(curve, point, d))); }
  catch { __ecInvalidJwk(); }
  // the canonical key carries the point of `d`, which x and y must name
  if (!__ecPoint(curve, der).equals(point)) __ecInvalidJwk();
  return { type: context, der };
}
const __ecdhState = new WeakMap();
function __ecdhFail(code, message) { throw Object.assign(new Error(message), { code }); }
function __ecdhEncode(bytes, encoding) {
  const out = Buffer.from(bytes);
  return encoding && encoding !== 'buffer' ? out.toString(encoding) : out;
}
const __ecdhFormats = {
  uncompressed: (point) => point,
  compressed: (point) => Buffer.concat([Buffer.from([2 + (point[point.length - 1] & 1)]), point.subarray(1, (point.length + 1) / 2)]),
  hybrid: (point) => Buffer.concat([Buffer.from([6 + (point[point.length - 1] & 1)]), point.subarray(1)]),
};
function __ecdhPoint(point, format) {
  const name = format || 'uncompressed';
  if (!Object.hasOwn(__ecdhFormats, name)) throw Object.assign(new TypeError('Invalid ECDH format: ' + __shownText(name)), { code: 'ERR_CRYPTO_ECDH_INVALID_FORMAT' });
  return __ecdhFormats[name](point);
}
function __ecdhKeep(ecdh, privateDer) {
  const state = __ecdhState.get(ecdh);
  state.privateDer = Buffer.from(privateDer);
  state.own = __ecPoint(__EC_CURVES[state.name], Buffer.from(globalThis.__ttEc('derive', state.privateDer)));
  state.point = state.own;
}
function __ecdhInvalidPrivate() {
  throw Object.assign(new RangeError('Private key is not valid for specified curve.'), { code: 'ERR_CRYPTO_INVALID_KEYTYPE' });
}
// another party's point as an SPKI; a hybrid point is the uncompressed one whose tag (06, 07)
// carries y's parity
function __ecdhSpki(name, bytes, code, message) {
  const point = Buffer.from(bytes);
  if ([6, 7].includes(point[0]) && (point[0] & 1) === (point[point.length - 1] & 1)) point[0] = 4;
  try { return Buffer.from(globalThis.__ttEc('point', Buffer.from(name), point)); }
  catch { return __ecdhFail(code, message); }
}
function __ecdhPeer(name, bytes) {
  return __ecdhSpki(name, bytes, 'ERR_CRYPTO_ECDH_INVALID_PUBLIC_KEY', 'Public key is not valid for specified curve');
}
function __ecdhInput(value, encoding) { return __keyBufferSource(typeof value === 'string' ? Buffer.from(value, encoding) : value); }
// the uncompressed point that `value` encodes
function __ecdhConverted(name, value, encoding) {
  const spki = __ecdhSpki(name, __ecdhInput(value, encoding), 'ERR_CRYPTO_OPERATION_FAILED', 'Failed to convert Buffer to EC_POINT');
  return __ecPoint(__EC_CURVES[name], spki);
}
class ECDH {
  static convertKey(key, curve, inputEncoding, outputEncoding, format) {
    if (typeof curve !== 'string') throw __keyArgType('curve', 'of type string', curve);
    return __ecdhEncode(__ecdhPoint(__ecdhConverted(__ecName(curve), key, inputEncoding), format), outputEncoding);
  }
  constructor(curve) {
    if (typeof curve !== 'string') throw __keyArgType('curve', 'of type string', curve);
    __ecdhState.set(this, { name: __ecName(curve) });
  }
  generateKeys(encoding, format) {
    __ecdhKeep(this, globalThis.__ttEc('generate', Buffer.from(__ecdhState.get(this).name))[0]);
    return this.getPublicKey(encoding, format);
  }
  getPublicKey(encoding, format) {
    const { point } = __ecdhState.get(this);
    if (!point) __ecdhFail('ERR_CRYPTO_OPERATION_FAILED', 'Failed to get ECDH public key');
    return __ecdhEncode(__ecdhPoint(point, format), encoding);
  }
  getPrivateKey(encoding) {
    const { name, privateDer } = __ecdhState.get(this);
    if (!privateDer) __ecdhFail('ERR_CRYPTO_OPERATION_FAILED', 'Failed to get ECDH private key');
    const scalar = __ecScalar(__EC_CURVES[name], privateDer);
    // as OpenSSL writes a number: without leading zeros
    return __ecdhEncode(scalar.subarray(scalar.findIndex((byte) => byte !== 0)), encoding);
  }
  setPrivateKey(key, encoding) {
    const given = Buffer.from(__ecdhInput(key, encoding));
    const bytes = given.subarray(Math.max(0, given.findIndex((byte) => byte !== 0)));
    const { name } = __ecdhState.get(this);
    if (bytes.length > __EC_CURVES[name].size) __ecdhInvalidPrivate();
    let privateDer;
    try { privateDer = globalThis.__ttEc('scalar', Buffer.from(name), bytes); }
    catch { __ecdhInvalidPrivate(); }
    __ecdhKeep(this, privateDer);
    return this;
  }
  // deprecated in Node: it leaves the private key, which then no longer fits
  setPublicKey(key, encoding) {
    const state = __ecdhState.get(this);
    state.point = __ecdhConverted(state.name, key, encoding);
    return this;
  }
  computeSecret(other, inputEncoding, outputEncoding) {
    const { name, privateDer, own, point } = __ecdhState.get(this);
    const peer = __ecdhPeer(name, __ecdhInput(other, inputEncoding));
    if (!privateDer) __ecdhFail('ERR_CRYPTO_OPERATION_FAILED', 'Failed to compute ECDH key');
    if (!own.equals(point)) __ecdhFail('ERR_CRYPTO_INVALID_KEYPAIR', 'Invalid key pair');
    return __ecdhEncode(globalThis.__ttEc('ecdh', privateDer, peer), outputEncoding);
  }
}
function __createECDH(curve) { return new ECDH(curve); }
