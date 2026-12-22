const test = globalThis.it ?? require('node:test').test;
// for what turbo-test refuses and Node offers
const limit = globalThis.it ?? test.skip;
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { Buffer } = require('node:buffer');
// keys, signatures and shared secrets written by Node 22
const NODE = require('./node-keys.json');

const data = Buffer.from('message');
const bytes = (text) => Buffer.from(text, 'base64');
const CURVES = ['prime256v1', 'secp384r1', 'secp521r1'];
const SIZES = { prime256v1: 32, secp384r1: 48, secp521r1: 66 };
const HASHES = ['sha1', 'sha256', 'sha384', 'sha512'];
const exported = (key, type) => key.export({ format: 'pem', type });

test("Node's private keys import from every format and export as Node writes them", () => {
  for (const curve of CURVES) {
    const node = NODE[curve];
    const forms = [
      node.pkcs8, node.sec1, { key: bytes(node.pkcs8Der), format: 'der', type: 'pkcs8' },
      { key: bytes(node.sec1Der), format: 'der', type: 'sec1' }, { key: node.jwk, format: 'jwk' },
    ];
    for (const form of forms) {
      const key = crypto.createPrivateKey(form);
      assert.deepEqual([key.type, key.asymmetricKeyType, key.asymmetricKeyDetails], ['private', 'ec', { namedCurve: curve }]);
      assert.equal(exported(key, 'pkcs8'), node.pkcs8);
      assert.equal(exported(key, 'sec1'), node.sec1);
      assert.equal(key.export({ format: 'der', type: 'sec1' }).toString('base64'), node.sec1Der);
      assert.deepEqual(key.export({ format: 'jwk' }), node.jwk);
    }
    for (const form of [node.spki, { key: bytes(node.spkiDer), format: 'der', type: 'spki' }, { key: node.publicJwk, format: 'jwk' }, node.pkcs8, node.sec1, { key: node.jwk, format: 'jwk' }]) {
      const key = crypto.createPublicKey(form);
      assert.equal(exported(key, 'spki'), node.spki);
      assert.deepEqual(key.export({ format: 'jwk' }), node.publicJwk);
    }
  }
});

test('signatures interoperate with Node under every digest and encoding', () => {
  for (const curve of CURVES) {
    const node = NODE[curve];
    const privateKey = crypto.createPrivateKey(node.pkcs8);
    for (const hash of HASHES) {
      const [der, raw] = node.signatures[hash].map(bytes);
      assert.equal(crypto.verify(hash, data, node.spki, der), true, curve + hash);
      assert.equal(crypto.verify(hash, data, { key: node.spki, dsaEncoding: 'ieee-p1363' }, raw), true, curve + hash);
      assert.equal(crypto.verify(hash, Buffer.from('other'), node.spki, der), false);
      assert.equal(crypto.verify(hash, data, node.spki, Buffer.alloc(8)), false);
      const mine = crypto.sign(hash, data, { key: privateKey, dsaEncoding: 'ieee-p1363' });
      assert.equal(mine.length, 2 * SIZES[curve]);
      assert.equal(crypto.verify(hash, data, { key: node.spki, dsaEncoding: 'ieee-p1363' }, mine), true);
      assert.equal(crypto.verify(hash, data, node.spki, crypto.sign(hash, data, privateKey)), true);
    }
    const signer = crypto.createSign('SHA384');
    signer.update(data);
    const verifier = crypto.createVerify('RSA-SHA384');
    verifier.update(data);
    assert.equal(verifier.verify(node.spki, signer.sign(privateKey)), true);
  }
});

test('generated pairs take every curve name and encoding', () => {
  for (const [namedCurve, name] of [['prime256v1', 'prime256v1'], ['P-256', 'prime256v1'], ['secp384r1', 'secp384r1'], ['P-384', 'secp384r1'], ['secp521r1', 'secp521r1'], ['P-521', 'secp521r1']]) {
    const pair = crypto.generateKeyPairSync('ec', { namedCurve });
    assert.equal(pair.publicKey.asymmetricKeyDetails.namedCurve, name);
    assert.equal(crypto.verify('sha256', data, pair.publicKey, crypto.sign('sha256', data, pair.privateKey)), true);
    const written = crypto.generateKeyPairSync('ec', { namedCurve, privateKeyEncoding: { format: 'pem', type: 'sec1' }, publicKeyEncoding: { format: 'der', type: 'spki' } });
    assert.match(written.privateKey, /^-----BEGIN EC PRIVATE KEY-----/);
    assert.equal(crypto.createPublicKey(written.privateKey).export({ format: 'der', type: 'spki' }).equals(written.publicKey), true);
  }
});

test('createECDH reads and writes what Node does', () => {
  for (const curve of CURVES) {
    const node = NODE[curve].ecdh;
    const mine = crypto.createECDH(curve);
    mine.setPrivateKey(node.private, 'base64');
    assert.equal(mine.getPrivateKey('base64'), node.private);
    for (const format of ['compressed', 'hybrid']) assert.equal(mine.getPublicKey('base64', format), node[format]);
    assert.equal(mine.getPublicKey('base64'), node.public);
    assert.equal(mine.computeSecret(node.peer, 'base64', 'base64'), node.secret);
    const other = crypto.createECDH(curve);
    const point = other.generateKeys();
    assert.equal(point.length, 1 + 2 * SIZES[curve]);
    assert.equal(mine.computeSecret(point).equals(other.computeSecret(mine.getPublicKey(null, 'hybrid'))), true);
  }
  const ecdh = crypto.createECDH('secp384r1');
  assert.throws(() => ecdh.getPublicKey(), { code: 'ERR_CRYPTO_OPERATION_FAILED' });
  assert.throws(() => ecdh.computeSecret(Buffer.from(NODE.secp384r1.ecdh.peer, 'base64')), { code: 'ERR_CRYPTO_OPERATION_FAILED' });
  ecdh.generateKeys();
  assert.throws(() => ecdh.computeSecret(Buffer.alloc(97)), { code: 'ERR_CRYPTO_ECDH_INVALID_PUBLIC_KEY' });
  assert.throws(() => ecdh.setPrivateKey(Buffer.alloc(48)), { code: 'ERR_CRYPTO_INVALID_KEYTYPE' });
  assert.throws(() => ecdh.getPublicKey('hex', 'x'), { code: 'ERR_CRYPTO_ECDH_INVALID_FORMAT' });
  ecdh.setPrivateKey(Buffer.from([1]));
  assert.deepEqual([ecdh.getPublicKey().length, ecdh.getPrivateKey().length], [97, 1]);
  assert.throws(() => crypto.createECDH('P-384'), { code: 'ERR_CRYPTO_INVALID_CURVE' });
});

test('diffieHellman agrees on each curve and refuses two curves', () => {
  for (const curve of CURVES) {
    const a = crypto.generateKeyPairSync('ec', { namedCurve: curve });
    const b = crypto.generateKeyPairSync('ec', { namedCurve: curve });
    const shared = crypto.diffieHellman({ privateKey: a.privateKey, publicKey: b.publicKey });
    assert.equal(shared.length, SIZES[curve]);
    assert.equal(shared.equals(crypto.diffieHellman({ privateKey: b.privateKey, publicKey: a.publicKey })), true);
  }
  const [one, two] = ['prime256v1', 'secp384r1'].map((namedCurve) => crypto.generateKeyPairSync('ec', { namedCurve }));
  assert.throws(() => crypto.diffieHellman({ privateKey: one.privateKey, publicKey: two.publicKey }), { code: 'ERR_OSSL_MISMATCHING_DOMAIN_PARAMETERS' });
});

test('KeyObjects and CryptoKeys of every curve convert', async () => {
  const subtle = crypto.webcrypto.subtle;
  for (const curve of CURVES) {
    const key = crypto.createPrivateKey(NODE[curve].pkcs8);
    const namedCurve = NODE[curve].jwk.crv;
    const mine = key.toCryptoKey({ name: 'ECDSA', namedCurve }, false, ['sign']);
    const signature = await subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, mine, data);
    assert.equal(crypto.verify('sha256', data, { key: NODE[curve].spki, dsaEncoding: 'ieee-p1363' }, Buffer.from(signature)), true);
    assert.deepEqual(crypto.KeyObject.from(mine).asymmetricKeyDetails, { namedCurve: curve });
  }
});

limit('a curve that is not offered is named', () => {
  const node = NODE.secp256k1;
  const named = /secp256k1/;
  for (const form of [node.pkcs8, node.sec1, node.spki, { key: node.jwk, format: 'jwk' }]) {
    assert.throws(() => crypto.createPublicKey(form), named);
  }
  assert.throws(() => crypto.createPrivateKey(node.pkcs8), named);
  assert.throws(() => crypto.generateKeyPairSync('ec', { namedCurve: 'secp256k1' }), named);
  assert.throws(() => crypto.createECDH('secp256k1'), named);
  assert.throws(() => crypto.generateKeyPairSync('ec', { namedCurve: 'nope' }), { code: 'ERR_CRYPTO_INVALID_CURVE' });
});

test('computeSecret takes a hybrid point only with its parity, and no compact one', () => {
  for (const curve of CURVES) {
    const mine = crypto.createECDH(curve);
    mine.generateKeys();
    const other = crypto.createECDH(curve);
    const point = other.generateKeys(null, 'hybrid');
    assert.equal(mine.computeSecret(point).length, SIZES[curve]);
    const wrong = Buffer.from(point);
    wrong[0] ^= 1;
    const compact = Buffer.concat([Buffer.from([5]), point.subarray(1, 1 + SIZES[curve])]);
    for (const bad of [wrong, compact]) assert.throws(() => mine.computeSecret(bad), { code: 'ERR_CRYPTO_ECDH_INVALID_PUBLIC_KEY' });
  }
});

test('ECDH converts points and takes a public key of its own', () => {
  for (const curve of CURVES) {
    const { public: point, compressed, hybrid } = NODE[curve].ecdh;
    const convert = (key, format) => crypto.ECDH.convertKey(key, curve, 'base64', 'base64', format);
    assert.deepEqual([convert(point, 'compressed'), convert(point, 'hybrid'), convert(compressed), convert(hybrid, '')], [compressed, hybrid, point, point]);
    const ecdh = crypto.createECDH(curve);
    ecdh.setPrivateKey(NODE[curve].ecdh.private, 'base64');
    ecdh.setPublicKey(NODE[curve].ecdh.peer, 'base64');
    assert.equal(convert(ecdh.getPublicKey('base64')), convert(NODE[curve].ecdh.peer));
    assert.throws(() => ecdh.computeSecret(point, 'base64'), { code: 'ERR_CRYPTO_INVALID_KEYPAIR' });
  }
  assert.throws(() => crypto.ECDH.convertKey(Buffer.alloc(4), 'prime256v1'), { code: 'ERR_CRYPTO_OPERATION_FAILED' });
  assert.throws(() => crypto.ECDH.convertKey(Buffer.alloc(4), 'nope'), { code: 'ERR_CRYPTO_INVALID_CURVE' });
});
