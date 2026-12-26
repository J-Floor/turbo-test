// What Node 24 does with keys and Node 22 does not: run with --node-features 24.
const testCase = globalThis.test || require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const util = require('node:util');
const hex = (text) => Buffer.from(text, 'hex');
const failure = (fn) => { try { fn(); } catch (error) { return `${error.name} ${error.code}: ${error.message}`; } return 'no error'; };
const message = Buffer.from('message');
const edPublic = (point) => crypto.createPublicKey({ key: hex('302a300506032b6570032100' + point), format: 'der', type: 'spki' });
// RFC 8032, 7.2
const ed = crypto.createPrivateKey({ key: hex('302e020100300506032b6570042204200305334e381af78f141cb666f6199f57bc3495335a256a95bd2a55bf546663f6'), format: 'der', type: 'pkcs8' });
const edPoint = 'dfc9425e4f968f7f0c29f0259cf5f9aed6851c2bb4ad8bfb860cfee0ab248292';

testCase('Ed25519 signs with a context', async () => {
  const text = hex('f726936d19c800494e3fdaff20b276a8'), key = edPublic(edPoint);
  const foo = hex('55a4cc2f70a54e04288c5f4cd1e45a7bb520b36292911876cada7323198dd87a8b36950b95130022907a7fb7c4e9b2d5f6cca685a587b4b21f4b888e4e7edb0d');
  const bar = hex('fc60d5872fc46b3aa69f8b5b4351d5808f92bcc044606db097abab6dbcb1aee3216c48e8b3b66431b5b186d1d28f8ee15a5ca2df6668346291c2043d4eb3e90d');
  assert.deepEqual(crypto.sign(null, text, { key: ed, context: Buffer.from('foo') }), foo);
  assert.deepEqual(await util.promisify(crypto.sign)(null, text, { key: ed, context: Buffer.from('bar') }), bar);
  const verify = (signature, context) => crypto.verify(null, text, context === undefined ? key : { key, context: Buffer.from(context) }, signature);
  assert.deepEqual([verify(foo, 'foo'), verify(foo, 'bar'), verify(foo), verify(foo, '')], [true, false, false, false]);
  const plain = crypto.sign(null, text, ed);
  assert.deepEqual([verify(plain, ''), verify(plain, 'foo')], [true, false]);
  assert.deepEqual(crypto.sign(null, text, { key: ed, context: Buffer.alloc(0) }), plain);
  assert.equal(verify(crypto.sign(null, text, { key: ed, context: Buffer.alloc(255) }), Buffer.alloc(255)), true);
  // with a context the digest is not looked at
  assert.deepEqual(crypto.sign('sha256', text, { key: ed, context: Buffer.from('foo') }), foo);
  assert.equal(crypto.verify('sha512', text, { key, context: Buffer.from('foo') }, foo), true);
  assert.match(failure(() => crypto.sign('sha256', text, { key: ed, context: Buffer.alloc(0) })), /ERR_OSSL_INVALID_DIGEST/);
});

testCase('a context is checked, and other keys have none', () => {
  const sign = (key, context) => failure(() => crypto.sign(null, message, { key, context }));
  const expected = (received) => `TypeError ERR_INVALID_ARG_TYPE: The "options.context" property must be an instance of Buffer, TypedArray, or DataView. Received ${received}`;
  assert.equal(sign(ed, 'c'), expected("type string ('c')"));
  assert.equal(sign(ed, null), expected('null'));
  assert.equal(sign(ed, new ArrayBuffer(1)), expected('an instance of ArrayBuffer'));
  assert.equal(sign(ed, Buffer.alloc(256)), 'RangeError ERR_OUT_OF_RANGE: context string must be at most 255 bytes');
  const { privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
  assert.equal(sign(privateKey, Buffer.from('c')), 'Error ERR_CRYPTO_OPERATION_FAILED: Context parameter is unsupported');
  assert.equal(sign(privateKey, Buffer.alloc(0)), 'no error');
  assert.equal(failure(() => crypto.createSign('sha256').update('a').sign({ key: privateKey, context: Buffer.from('c') })), 'no error');
  assert.equal(failure(() => crypto.createSign('sha256').update('a').sign({ key: privateKey, context: 'c' })), 'no error');
});

testCase('no signature with a point of small order is valid', () => {
  const one = '01' + '00'.repeat(31), points = [one, '00'.repeat(32), 'ec' + 'ff'.repeat(30) + '7f', 'ee' + 'ff'.repeat(31), 'c7176a703d4dd84fba3c0b760d10670f2a2053fa2c39ccc64ec7fd7792ac037a'];
  for (const key of points) {
    for (const point of points) assert.equal(crypto.verify(null, message, edPublic(key), hex(point + '00'.repeat(32))), false);
  }
});

testCase('a JWK has the public key of its private one', () => {
  const jwk = ed.export({ format: 'jwk' }), other = crypto.generateKeyPairSync('ed25519').publicKey.export({ format: 'jwk' });
  const read = (create, key) => failure(() => create({ key, format: 'jwk' }));
  const invalid = 'TypeError ERR_CRYPTO_INVALID_JWK: Invalid JWK OKP key';
  for (const create of [crypto.createPrivateKey, crypto.createPublicKey]) {
    assert.equal(read(create, jwk), 'no error');
    for (const change of [{ x: other.x }, { x: undefined }, { x: 'AAAA' }, { d: 5 }, { d: 'AAAA' }, { crv: 'X25519' }, { crv: 'ed25519' }, { crv: 5 }]) assert.equal(read(create, { ...jwk, ...change }), invalid, JSON.stringify(Object.keys(change)));
    assert.equal(read(create, { ...jwk, kty: 5 }), 'TypeError ERR_CRYPTO_INVALID_JWK: Invalid JWK format');
    assert.equal(read(create, { ...jwk, kty: 'oct' }), 'TypeError ERR_CRYPTO_INVALID_JWK: oct is not a supported JWK key type');
  }
  assert.equal(read(crypto.createPrivateKey, other), 'TypeError ERR_CRYPTO_INVALID_JWK: JWK does not contain private key material');
});

testCase('diffieHellman takes a callback and encoded keys', async () => {
  const a = crypto.generateKeyPairSync('x25519'), b = crypto.generateKeyPairSync('x25519');
  const keys = { privateKey: a.privateKey, publicKey: b.publicKey }, shared = crypto.diffieHellman(keys);
  assert.deepEqual(await util.promisify(crypto.diffieHellman)(keys), shared);
  let later = false;
  const done = new Promise((resolve) => crypto.diffieHellman(keys, (error, secret) => resolve([later, error, secret])));
  later = true;
  assert.deepEqual(await done, [true, null, shared]);
  const pem = { privateKey: a.privateKey.export({ type: 'pkcs8', format: 'pem' }), publicKey: b.publicKey.export({ type: 'spki', format: 'pem' }) };
  assert.deepEqual(crypto.diffieHellman(pem), shared);
  assert.deepEqual(crypto.diffieHellman({ privateKey: { key: a.privateKey.export({ format: 'jwk' }), format: 'jwk' }, publicKey: b.publicKey }), shared);
  assert.equal(failure(() => crypto.diffieHellman(keys, 5)), 'TypeError ERR_INVALID_ARG_TYPE: The "callback" argument must be of type function. Received type number (5)');
  assert.match(failure(() => crypto.diffieHellman({ privateKey: a.privateKey, publicKey: 5 })), /^TypeError ERR_INVALID_ARG_TYPE: The "options.publicKey" property must be of type string or an instance of .* Received type number \(5\)$/);
  const zero = crypto.createPublicKey({ key: hex('302a300506032b656e032100' + '00'.repeat(32)), format: 'der', type: 'spki' });
  await assert.rejects(util.promisify(crypto.diffieHellman)({ privateKey: a.privateKey, publicKey: zero }), /failed during derivation/);
});

// Node 24 has the raw formats and turbo-test does not: it does not call them invalid.
if (globalThis.__ttNodeFeatures) {
  testCase('the raw key formats are named as not supported', () => {
    for (const format of ['raw-public', 'raw-private', 'raw-seed']) {
      const expected = `Error undefined: turbo-test: Key format ${format} is not supported`;
      assert.equal(failure(() => ed.export({ format })), expected);
      assert.equal(failure(() => crypto.createPrivateKey({ key: Buffer.alloc(32), format, asymmetricKeyType: 'ed25519' })), expected);
      assert.equal(failure(() => crypto.generateKeyPairSync('ed25519', { publicKeyEncoding: { format } })), expected);
    }
    assert.match(failure(() => ed.export({ format: 'zz' })), /ERR_INVALID_ARG_VALUE/);
  });
}
