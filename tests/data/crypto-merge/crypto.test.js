// Node's crypto surfaces that several implementations share: scrypt, HKDF and RSA beside the
// native digests and HMAC, KeyObject and CryptoKey, and jose over them. Expectations are Node's.
import assert from 'node:assert/strict';
import * as crypto from 'node:crypto';
import { types, promisify } from 'node:util';
import * as jose from 'jose';

const { subtle } = crypto.webcrypto;
const hex = (bytes) => Buffer.from(bytes).toString('hex');
const text = new TextEncoder().encode('message');
const RSA = { name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]) };

test('scrypt derives the RFC 7914 key, sync and async', async () => {
  const expected = 'fdbabe1c9d3472007856e7190d01e9fe7c6ad7cbc8237830e77376634b3731622eaf30d92e22a3886ff109279d9830dac727afb94a83ee6d8360cbdfa2cc0640';
  const options = { N: 1024, r: 8, p: 16 };
  assert.equal(hex(crypto.scryptSync('password', 'NaCl', 64, options)), expected);
  assert.equal(hex(await promisify(crypto.scrypt)('password', 'NaCl', 64, options)), expected);
});

test('hkdf derives the RFC 5869 key', () => {
  const ikm = Buffer.alloc(22, 0x0b);
  const salt = Buffer.from('000102030405060708090a0b0c', 'hex');
  const info = Buffer.from('f0f1f2f3f4f5f6f7f8f9', 'hex');
  assert.equal(
    hex(crypto.hkdfSync('sha256', ikm, salt, info, 42)),
    '3cb25f25faacd57a90434f64d0362f2a2d2d0a90cf1a5a4c5db02d56ecc4c5bf34007208d5b887185865',
  );
});

test('hkdf derives with SHA-384 and SHA-512', () => {
  const derive = (hash) => hex(crypto.hkdfSync(hash, 'k', 's', 'i', 80));
  assert.equal(derive('sha384'), 'c49ac0edfdf6f2aeab72ae96a060393625c51c2adc13073d62fa241cc93e795f717c76455e666341a05609fdcf2bf196dbca78132baa4dc1d9c96ae1294982db2385078ce393b91c7e7db8295934358e');
  assert.equal(derive('sha512'), 'acb4a5817099e1cffbc2c598990cac54560fbca74dcbef9ede3d0b6013bcbc009297e649327b1584da7ea5d7fd384bd55c7d3bce5bdc40c7ea43de65f651be9c317f9a3d7abf7a32c3ac11130886ebe0');
});

test('HMAC SHA-512 agrees between createHmac, a secret KeyObject and subtle', async () => {
  const expected = '164b7a7bfcf819e2e395fbe73b56e0a387bd64222e831fd610270cd7ea2505549758bf75c05a994a6d034f65f8f0e6fdcaeab1a34d4a6b4b636e070a38bce737';
  const data = 'what do ya want for nothing?';
  assert.equal(crypto.createHmac('sha512', 'Jefe').update(data).digest('hex'), expected);
  assert.equal(crypto.createHmac('sha512', crypto.createSecretKey(Buffer.from('Jefe'))).update(data).digest('hex'), expected);
  const key = await subtle.importKey('raw', Buffer.from('Jefe'), { name: 'HMAC', hash: 'SHA-512' }, true, ['sign', 'verify']);
  assert.deepEqual([key.algorithm.hash.name, key.algorithm.length, types.isCryptoKey(key)], ['SHA-512', 32, true]);
  assert.equal(hex(await subtle.sign('HMAC', key, Buffer.from(data))), expected);
  assert.equal(crypto.KeyObject.from(key).symmetricKeySize, 4);
});

test('RSA keys import, export, sign and verify through subtle', async () => {
  for (const hash of ['SHA-256', 'SHA-384', 'SHA-512']) {
    const pair = await subtle.generateKey({ ...RSA, hash }, true, ['sign', 'verify']);
    assert.ok(types.isCryptoKey(pair.privateKey) && types.isCryptoKey(pair.publicKey));
    const pkcs8 = await subtle.exportKey('pkcs8', pair.privateKey);
    const spki = await subtle.exportKey('spki', pair.publicKey);
    const jwk = await subtle.exportKey('jwk', pair.publicKey);
    assert.deepEqual([jwk.kty, jwk.alg, jwk.key_ops], ['RSA', 'RS' + hash.slice(4), ['verify']]);
    const algorithm = { name: RSA.name, hash };
    const signer = await subtle.importKey('pkcs8', pkcs8, algorithm, false, ['sign']);
    const signature = await subtle.sign(RSA.name, signer, text);
    for (const [format, data] of [['spki', spki], ['jwk', jwk]]) {
      const verifier = await subtle.importKey(format, data, algorithm, true, ['verify']);
      assert.equal(await subtle.verify(RSA.name, verifier, signature, text), true, format);
    }
    await assert.rejects(subtle.exportKey('pkcs8', signer), { name: 'InvalidAccessError' });
    const copy = structuredClone(signer);
    assert.equal(hex(await subtle.sign(RSA.name, copy, text)), hex(signature));
  }
});

test('RSA keys convert between KeyObject and CryptoKey', async () => {
  const pair = await subtle.generateKey({ ...RSA, hash: 'SHA-256' }, true, ['sign', 'verify']);
  const privateObject = crypto.KeyObject.from(pair.privateKey);
  const publicObject = crypto.KeyObject.from(pair.publicKey);
  assert.deepEqual([privateObject.type, privateObject.asymmetricKeyType, publicObject.type], ['private', 'rsa', 'public']);
  assert.ok(types.isKeyObject(privateObject));
  assert.equal(privateObject.asymmetricKeyDetails.modulusLength, 2048);
  const algorithm = { name: RSA.name, hash: 'SHA-256' };
  const signer = privateObject.toCryptoKey(algorithm, false, ['sign']);
  const verifier = publicObject.toCryptoKey(algorithm, true, ['verify']);
  const signature = await subtle.sign(RSA.name, signer, text);
  assert.equal(await subtle.verify(RSA.name, verifier, signature, text), true);
  assert.equal(crypto.verify('sha256', text, publicObject, Buffer.from(signature)), true);
});

test('jose signs and verifies HS512, EdDSA and RS256', async () => {
  const secret = new TextEncoder().encode('a'.repeat(64));
  const hs = await new jose.SignJWT({ n: 1 }).setProtectedHeader({ alg: 'HS512' }).sign(secret);
  assert.equal((await jose.jwtVerify(hs, secret)).payload.n, 1);
  for (const alg of ['EdDSA', 'RS256']) {
    const { publicKey, privateKey } = await jose.generateKeyPair(alg, { extractable: true });
    const token = await new jose.SignJWT({ n: 2 }).setProtectedHeader({ alg }).sign(privateKey);
    const imported = await jose.importJWK(await jose.exportJWK(publicKey), alg);
    assert.equal((await jose.jwtVerify(token, imported)).payload.n, 2, alg);
    const pem = await jose.exportPKCS8(privateKey);
    assert.ok(await jose.importPKCS8(pem, alg));
  }
});
