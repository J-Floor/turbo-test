const test = globalThis.it ?? require('node:test').test;
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { types } = require('node:util');
const { Buffer } = require('node:buffer');

const subtle = crypto.webcrypto.subtle;
const hex = (text) => Buffer.from(text, 'hex');
const b64u = (text) => hex(text).toString('base64url');
// RFC 8032 section 7.1, test 1
const ED = {
  seed: '9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60',
  public: 'd75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a',
  signature: 'e5564300c360ac729086e2cc806e828a84877f1eb8e5d974d873e065224901555fb8821590a33bacc61e39701cf9b46bd25bf5f0595bbe24655141438e7a100b',
};
// RFC 7748 section 6.1
const X = {
  alice: '77076d0a7318a57d3c16c17251b26645df4c2f87ebc0992ab177fba51db92c2a',
  alicePublic: '8520f0098930a754748b7ddcb43ef75a0dbf3a0d26381af4eba4a98eaa9b4e6a',
  bobPublic: 'de9edb7d7b7dc1b4d35b61c2ece435373f8343c85b78674dadfc7e146f882b4f',
  shared: '4a5d9d5ba4ce2de1728e3bf480350f25e07e21c947d19e3376f09b3c1e161742',
};
const edJwk = { kty: 'OKP', crv: 'Ed25519', x: b64u(ED.public), d: b64u(ED.seed) };
const xJwk = { kty: 'OKP', crv: 'X25519', x: b64u(X.alicePublic), d: b64u(X.alice) };
const edPkcs8 = hex('302e020100300506032b657004220420' + ED.seed);
const edSpki = hex('302a300506032b6570032100' + ED.public);
const alice = () => subtle.importKey('jwk', xJwk, 'X25519', true, ['deriveBits', 'deriveKey']);
const bob = () => subtle.importKey('raw', hex(X.bobPublic), 'X25519', true, []);
const bits = async (key, length) => Buffer.from(await subtle.deriveBits({ name: 'X25519', public: await bob() }, key, length)).toString('hex');

test('generateKey takes either curve in any case', async () => {
  for (const [given, name, usages, mine, theirs] of [
    ['Ed25519', 'Ed25519', ['verify', 'sign'], ['sign'], ['verify']],
    ['ED25519', 'Ed25519', ['sign', 'sign'], ['sign'], []],
    ['ed25519', 'Ed25519', ['sign'], ['sign'], []],
    ['X25519', 'X25519', ['deriveBits', 'deriveKey'], ['deriveKey', 'deriveBits'], []],
    ['x25519', 'X25519', ['deriveBits'], ['deriveBits'], []],
  ]) {
    const { publicKey, privateKey } = await subtle.generateKey({ name: given }, false, usages);
    assert.deepEqual([privateKey.type, privateKey.algorithm.name, privateKey.extractable, privateKey.usages], ['private', name, false, mine]);
    assert.deepEqual([publicKey.type, publicKey.extractable, publicKey.usages], ['public', true, theirs]);
    assert.ok(privateKey instanceof CryptoKey && types.isCryptoKey(privateKey) && !types.isKeyObject(privateKey));
    assert.equal(Object.prototype.toString.call(privateKey), '[object CryptoKey]');
    assert.equal(privateKey.constructor.name, 'CryptoKey');
  }
  await assert.rejects(subtle.generateKey('Ed25519', true, ['encrypt']), { name: 'SyntaxError' });
  await assert.rejects(subtle.generateKey('Ed25519', true, ['verify']), { name: 'SyntaxError' });
  await assert.rejects(subtle.generateKey('X25519', true, []), { name: 'SyntaxError' });
  assert.throws(() => new CryptoKey(), TypeError);
});

test('Ed25519 keys sign the RFC 8032 vector from every private format', async () => {
  for (const [format, data] of [['jwk', edJwk], ['pkcs8', edPkcs8]]) {
    const key = await subtle.importKey(format, data, 'Ed25519', true, ['sign']);
    assert.equal(Buffer.from(await subtle.sign('Ed25519', key, new Uint8Array())).toString('hex'), ED.signature, format);
  }
  for (const [format, data] of [['raw', hex(ED.public)], ['spki', edSpki], ['jwk', { kty: 'OKP', crv: 'Ed25519', x: edJwk.x, alg: 'EdDSA' }]]) {
    const key = await subtle.importKey(format, data, { name: 'ED25519' }, true, ['verify']);
    assert.equal(await subtle.verify('ed25519', key, hex(ED.signature), new Uint8Array()), true, format);
    assert.equal(await subtle.verify('Ed25519', key, hex(ED.signature), new Uint8Array(1)), false, format);
  }
});

test('exportKey writes each format of each key type', async () => {
  const mine = await subtle.importKey('jwk', edJwk, 'Ed25519', true, ['sign']);
  const theirs = await subtle.importKey('raw', hex(ED.public), 'Ed25519', true, ['verify']);
  assert.equal(Buffer.from(await subtle.exportKey('pkcs8', mine)).toString('hex'), edPkcs8.toString('hex'));
  assert.equal(Buffer.from(await subtle.exportKey('spki', theirs)).toString('hex'), edSpki.toString('hex'));
  assert.equal(Buffer.from(await subtle.exportKey('raw', theirs)).toString('hex'), ED.public);
  const jwk = await subtle.exportKey('jwk', mine);
  assert.deepEqual([jwk.kty, jwk.crv, jwk.x, jwk.d, jwk.alg, jwk.ext, jwk.key_ops], ['OKP', 'Ed25519', edJwk.x, edJwk.d, 'Ed25519', true, ['sign']]);
  const agreement = await subtle.exportKey('jwk', await alice());
  assert.deepEqual([agreement.x, agreement.d, agreement.alg], [xJwk.x, xJwk.d, undefined]);
  await assert.rejects(subtle.exportKey('raw', mine), { name: /^(NotSupported|InvalidAccess)Error$/ });
  await assert.rejects(subtle.exportKey('pkcs8', theirs), { name: 'InvalidAccessError' });
  const sealed = await subtle.importKey('jwk', edJwk, 'Ed25519', false, ['sign']);
  await assert.rejects(subtle.exportKey('jwk', sealed), { name: 'InvalidAccessError' });
});

test('importKey refuses what Node refuses', async () => {
  const load = (format, data, name, usages, extractable = false) => subtle.importKey(format, data, name, extractable, usages);
  await assert.rejects(load('raw', hex(ED.public), 'Ed25519', ['sign']), { name: 'SyntaxError' });
  await assert.rejects(load('pkcs8', edPkcs8, 'Ed25519', []), { name: 'SyntaxError' });
  await assert.rejects(load('raw', hex(ED.public).subarray(1), 'Ed25519', ['verify']), { name: 'DataError' });
  await assert.rejects(load('spki', edSpki, 'X25519', []), { name: 'DataError' });
  await assert.rejects(load('spki', new Uint8Array(44), 'Ed25519', ['verify']), { name: 'DataError' });
  for (const change of [{ kty: 'EC' }, { crv: 'X25519' }, { alg: 'HS256' }, { key_ops: ['verify'] }, { use: 'enc' }, { x: b64u(X.alicePublic) }]) {
    await assert.rejects(load('jwk', { ...edJwk, ...change }, 'Ed25519', ['sign']), { name: 'DataError' }, JSON.stringify(change));
  }
  await assert.rejects(load('jwk', { ...edJwk, ext: false }, 'Ed25519', ['sign'], true), { name: 'DataError' });
});

test('X25519 derives the RFC 7748 secret as bits and keys', async () => {
  const key = await alice();
  assert.equal(await bits(key, null), X.shared);
  assert.equal(await bits(key, 256), X.shared);
  assert.equal(await bits(key, 128), X.shared.slice(0, 32));
  assert.equal(await bits(key, 7), '4a');
  await assert.rejects(bits(key, 264), { name: 'OperationError' });
  const peer = { name: 'X25519', public: await bob() };
  const aes = await subtle.deriveKey(peer, key, { name: 'AES-GCM', length: 256 }, true, ['encrypt']);
  assert.equal(Buffer.from(await subtle.exportKey('raw', aes)).toString('hex'), X.shared);
  const mac = await subtle.deriveKey(peer, key, { name: 'HMAC', hash: 'SHA-256', length: 128 }, true, ['sign']);
  assert.equal(Buffer.from(await subtle.exportKey('raw', mac)).toString('hex'), X.shared.slice(0, 32));
  await assert.rejects(subtle.deriveKey(peer, key, { name: 'HMAC', hash: 'SHA-256' }, true, ['sign']), { name: 'OperationError' });
  const password = await subtle.deriveKey(peer, key, 'PBKDF2', false, ['deriveBits']);
  assert.equal(password.algorithm.name, 'PBKDF2');
  const low = await subtle.importKey('raw', new Uint8Array(32), 'X25519', false, []);
  await assert.rejects(subtle.deriveBits({ name: 'X25519', public: low }, key, 256), { name: 'OperationError' });
  await assert.rejects(subtle.deriveBits({ name: 'X25519', public: key }, key, 256), { name: 'InvalidAccessError' });
  await assert.rejects(subtle.deriveBits({ name: 'X25519' }, key, 256), TypeError);
});

test('structuredClone keeps a CryptoKey', async () => {
  const key = await subtle.importKey('jwk', edJwk, 'Ed25519', false, ['sign']);
  const copy = structuredClone(key);
  assert.ok(copy !== key && copy instanceof CryptoKey);
  assert.deepEqual([copy.type, copy.algorithm, copy.extractable, copy.usages], ['private', { name: 'Ed25519' }, false, ['sign']]);
  assert.equal(Buffer.from(await subtle.sign('Ed25519', copy, new Uint8Array())).toString('hex'), ED.signature);
  const inside = structuredClone({ key }).key;
  assert.deepEqual([inside.type, inside.algorithm, inside.extractable, inside.usages], ['private', { name: 'Ed25519' }, false, ['sign']]);
});

test('PBKDF2 keys derive other keys', async () => {
  const base = await subtle.importKey('raw', Buffer.from('password'), 'PBKDF2', false, ['deriveKey']);
  const params = { name: 'PBKDF2', hash: 'SHA-256', salt: Buffer.from('salt'), iterations: 2 };
  const key = await subtle.deriveKey(params, base, { name: 'AES-GCM', length: 128 }, true, ['encrypt']);
  assert.equal(Buffer.from(await subtle.exportKey('raw', key)).toString('hex'), 'ae4d0c95af6b46d32d0adff928f06dd0');
});

test('KeyObjects are what key libraries look for', async () => {
  const secret = crypto.createSecretKey(Buffer.from('k'.repeat(32)));
  const pair = crypto.generateKeyPairSync('ed25519');
  for (const [key, name, type] of [[secret, 'SecretKeyObject', 'secret'], [pair.publicKey, 'PublicKeyObject', 'public'], [pair.privateKey, 'PrivateKeyObject', 'private']]) {
    assert.deepEqual([key.constructor.name, key.type, Object.prototype.toString.call(key)], [name, type, '[object KeyObject]']);
    assert.ok(key instanceof crypto.KeyObject && types.isKeyObject(key) && !types.isCryptoKey(key));
  }
  assert.equal(secret.symmetricKeySize, 32);
  assert.equal(secret.export().toString(), 'k'.repeat(32));
  assert.deepEqual(secret.export({ format: 'jwk' }), { kty: 'oct', k: Buffer.from('k'.repeat(32)).toString('base64url') });
  assert.equal(crypto.createSecretKey('6162', 'hex').export().toString(), 'ab');
  assert.equal(secret.equals(crypto.createSecretKey(Buffer.from('k'.repeat(32)))), true);
  assert.equal(secret.equals(pair.publicKey), false);
  assert.throws(() => secret.export({ format: 'pem' }), { code: 'ERR_INVALID_ARG_VALUE' });
  assert.throws(() => crypto.createSecretKey(1), { code: 'ERR_INVALID_ARG_TYPE' });
  assert.throws(() => crypto.createPublicKey(secret), { code: 'ERR_CRYPTO_INVALID_KEY_OBJECT_TYPE' });
});

test('KeyObjects and CryptoKeys convert into each other and key an HMAC', async () => {
  const bytes = Buffer.from('k'.repeat(32));
  const expected = crypto.createHmac('sha256', bytes).update('a').digest('hex');
  const secret = crypto.createSecretKey(bytes);
  const webKey = await subtle.importKey('raw', bytes, { name: 'HMAC', hash: 'SHA-256' }, true, ['sign']);
  for (const key of [secret, webKey, crypto.KeyObject.from(webKey)]) {
    assert.equal(crypto.createHmac('sha256', key).update('a').digest('hex'), expected);
  }
  const converted = secret.toCryptoKey({ name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  assert.equal(Buffer.from(await subtle.sign('HMAC', converted, Buffer.from('a'))).toString('hex'), expected);
  const mine = await subtle.importKey('jwk', edJwk, 'Ed25519', true, ['sign']);
  const object = crypto.KeyObject.from(mine);
  assert.deepEqual([object.type, object.asymmetricKeyType], ['private', 'ed25519']);
  assert.equal(crypto.sign(null, Buffer.alloc(0), object).toString('hex'), ED.signature);
  const back = object.toCryptoKey('ed25519', false, ['sign']);
  assert.equal(Buffer.from(await subtle.sign('Ed25519', back, new Uint8Array())).toString('hex'), ED.signature);
  assert.throws(() => crypto.createHmac('sha256', object), { code: 'ERR_CRYPTO_INVALID_KEY_OBJECT_TYPE' });
  assert.throws(() => crypto.KeyObject.from({}), { code: 'ERR_INVALID_ARG_TYPE' });
});
