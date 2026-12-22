const test = globalThis.it ?? require('node:test').test;
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { Buffer } = require('node:buffer');
// written by Node 22: each curve's keys, another party's point and the secret they share
const NODE = require('./node-keys.json');

const subtle = crypto.webcrypto.subtle;
const bytes = (text) => Buffer.from(text, 'base64');
const base64 = (value) => Buffer.from(value).toString('base64');
const CURVES = [['P-256', 'prime256v1', 32], ['P-384', 'secp384r1', 48], ['P-521', 'secp521r1', 66]];
const BOTH = ['deriveKey', 'deriveBits'];
const make = (name, namedCurve, usages, extractable = true) => subtle.generateKey({ name, namedCurve }, extractable, usages);

test('ECDSA and ECDH pairs generate on every curve', async () => {
  for (const [namedCurve, , size] of CURVES) {
    for (const [name, usages, mine, theirs] of [['ECDSA', ['sign', 'verify'], ['sign'], ['verify']], ['ECDH', BOTH, BOTH, []]]) {
      const { privateKey, publicKey } = await make(name, namedCurve, usages, false);
      assert.deepEqual([privateKey.type, privateKey.extractable, privateKey.usages], ['private', false, mine]);
      assert.deepEqual([publicKey.type, publicKey.extractable, publicKey.usages], ['public', true, theirs]);
      for (const key of [privateKey, publicKey]) assert.deepEqual(key.algorithm, { name, namedCurve });
      assert.equal((await subtle.exportKey('raw', publicKey)).byteLength, 2 * size + 1);
    }
  }
  await assert.rejects(make('ECDH', 'P-256', []), { name: 'SyntaxError' });
  await assert.rejects(make('ECDH', 'P-256', ['sign']), { name: 'SyntaxError' });
  await assert.rejects(make('ECDH', 'P-192', BOTH), { name: 'NotSupportedError' });
});

test('both sides derive the secret Node derives', async () => {
  for (const [namedCurve, curve, size] of CURVES) {
    const algorithm = { name: 'ECDH', namedCurve };
    const node = NODE[curve];
    const mine = await subtle.importKey('raw', bytes(node.ecdh.public), algorithm, true, []);
    const peer = await subtle.importKey('raw', bytes(node.ecdh.peer), algorithm, true, []);
    const ecdh = crypto.createECDH(curve);
    ecdh.setPrivateKey(node.ecdh.private, 'base64');
    const point = ecdh.getPublicKey();
    const half = (from) => point.subarray(from, from + size).toString('base64url');
    const d = Buffer.concat([Buffer.alloc(size), ecdh.getPrivateKey()]).subarray(-size).toString('base64url');
    // an alg in the JWK does not count for ECDH
    const jwk = { kty: 'EC', crv: namedCurve, x: half(1), y: half(1 + size), d, alg: 'ECDH-ES' };
    const privateKey = await subtle.importKey('jwk', jwk, algorithm, true, BOTH);
    assert.equal(base64(await subtle.deriveBits({ name: 'ECDH', public: peer }, privateKey, null)), node.ecdh.secret);
    const pair = await make('ECDH', namedCurve, BOTH);
    const one = await subtle.deriveBits({ name: 'ECDH', public: mine }, pair.privateKey, 8 * size);
    const two = await subtle.deriveBits({ name: 'ECDH', public: pair.publicKey }, privateKey);
    assert.equal(base64(one), base64(two));
  }
});

test('keys keep their value through every format', async () => {
  for (const [namedCurve, curve] of CURVES) {
    const algorithm = { name: 'ECDH', namedCurve };
    const { pkcs8Der, spkiDer, jwk } = NODE[curve];
    const privateKey = await subtle.importKey('pkcs8', bytes(pkcs8Der), algorithm, true, ['deriveBits']);
    const publicKey = await subtle.importKey('spki', bytes(spkiDer), algorithm, true, []);
    assert.equal(base64(await subtle.exportKey('pkcs8', privateKey)), pkcs8Der);
    assert.equal(base64(await subtle.exportKey('spki', publicKey)), spkiDer);
    assert.deepEqual(await subtle.exportKey('jwk', privateKey), { ...jwk, key_ops: ['deriveBits'], ext: true });
    assert.equal(crypto.KeyObject.from(publicKey).asymmetricKeyDetails.namedCurve, curve);
    assert.equal(crypto.createPrivateKey(NODE[curve].pkcs8).toCryptoKey(algorithm, false, BOTH).algorithm.name, 'ECDH');
  }
});

test('deriveKey makes a key that both sides share, and deriveBits cuts to its length', async () => {
  const one = await make('ECDH', 'P-256', BOTH);
  const two = await make('ECDH', 'P-256', BOTH);
  const aes = { name: 'AES-GCM', length: 256 };
  const sealing = await subtle.deriveKey({ name: 'ECDH', public: two.publicKey }, one.privateKey, aes, true, ['encrypt']);
  const opening = await subtle.deriveKey({ name: 'ECDH', public: one.publicKey }, two.privateKey, aes, true, ['decrypt']);
  const iv = Buffer.alloc(12);
  const sealed = await subtle.encrypt({ name: 'AES-GCM', iv }, sealing, Buffer.from('message'));
  assert.equal(Buffer.from(await subtle.decrypt({ name: 'AES-GCM', iv }, opening, sealed)).toString(), 'message');
  const derive = (length) => subtle.deriveBits({ name: 'ECDH', public: two.publicKey }, one.privateKey, length);
  const all = Buffer.from(await derive(256));
  assert.equal(Buffer.from(await derive(128)).equals(all.subarray(0, 16)), true);
  assert.equal((await derive(8.5)).byteLength, 1);
  await assert.rejects(derive(264), { name: 'OperationError' });
  for (const length of [-8, 2 ** 32]) await assert.rejects(derive(length), { name: 'TypeError', code: 'ERR_OUT_OF_RANGE' });
  for (const length of [NaN, Infinity, 'x']) await assert.rejects(derive(length), { name: 'TypeError', code: 'ERR_INVALID_ARG_TYPE' });
});

test('keys that do not belong together are refused', async () => {
  const one = await make('ECDH', 'P-256', BOTH);
  const wide = await make('ECDH', 'P-384', BOTH);
  const signing = await make('ECDSA', 'P-256', ['sign', 'verify']);
  const onlyBits = await make('ECDH', 'P-256', ['deriveBits']);
  const derive = (key, other) => subtle.deriveBits({ name: 'ECDH', public: other }, key, 128);
  const refused = { name: 'InvalidAccessError' };
  await assert.rejects(derive(one.privateKey, wide.publicKey), refused);
  await assert.rejects(derive(one.privateKey, signing.publicKey), refused);
  await assert.rejects(derive(one.privateKey, one.privateKey), refused);
  await assert.rejects(derive(signing.privateKey, one.publicKey), refused);
  const aes = { name: 'AES-GCM', length: 128 };
  await assert.rejects(subtle.deriveKey({ name: 'ECDH', public: one.publicKey }, onlyBits.privateKey, aes, true, ['encrypt']), refused);
  await assert.rejects(subtle.sign('ECDH', one.privateKey, Buffer.from('x')), { name: 'NotSupportedError' });
  await assert.rejects(subtle.importKey('raw', Buffer.alloc(65), { name: 'ECDH', namedCurve: 'P-256' }, true, []), { name: 'DataError' });
});
