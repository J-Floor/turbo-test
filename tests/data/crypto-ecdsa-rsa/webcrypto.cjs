const test = globalThis.it ?? require('node:test').test;
// for what turbo-test refuses and Node offers
const limit = globalThis.it ?? test.skip;
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { Buffer } = require('node:buffer');
// keys, signatures and a ciphertext written by Node 22
const NODE = require('./node-keys.json');

// a selection of published vectors, each naming its source: Wycheproof
// (github.com/C2SP/wycheproof, testvectors_v1) and NIST CAVP (FIPS 186 signature verification)
const VECTORS = require('./vectors.json');

const subtle = crypto.webcrypto.subtle;
const data = Buffer.from('message');
const bytes = (text) => Buffer.from(text, 'base64');
const hex = (value) => Buffer.from(value).toString('base64');
const exponent = new Uint8Array([1, 0, 1]);
const rsa = (name, hash) => ({ name, modulusLength: 2048, publicExponent: exponent, hash });
const CASES = {
  ES256: { key: { name: 'ECDSA', namedCurve: 'P-256' }, sign: { name: 'ECDSA', hash: 'SHA-256' } },
  ES384: { key: { name: 'ECDSA', namedCurve: 'P-384' }, sign: { name: 'ECDSA', hash: { name: 'SHA-384' } } },
  ES512: { key: { name: 'ECDSA', namedCurve: 'P-521' }, sign: { name: 'ECDSA', hash: 'SHA-512' } },
  RS256: { key: { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, sign: { name: 'RSASSA-PKCS1-v1_5' } },
  PS256: { key: { name: 'RSA-PSS', hash: 'SHA-256' }, sign: { name: 'RSA-PSS', saltLength: 32 } },
};
const load = async (label, key) => {
  const node = NODE[label];
  return {
    jwkPrivate: await subtle.importKey('jwk', node.private, key, true, ['sign']),
    jwkPublic: await subtle.importKey('jwk', node.public, key, true, ['verify']),
    pkcs8: await subtle.importKey('pkcs8', bytes(node.pkcs8), key, true, ['sign']),
    spki: await subtle.importKey('spki', bytes(node.spki), key, true, ['verify']),
  };
};

test("Node's keys import from every format and export as Node writes them", async () => {
  for (const [label, { key }] of Object.entries(CASES)) {
    const node = NODE[label];
    const keys = await load(label, key);
    for (const half of [keys.jwkPrivate, keys.pkcs8]) {
      assert.equal(hex(await subtle.exportKey('pkcs8', half)), node.pkcs8, label);
      assert.deepEqual(await subtle.exportKey('jwk', half), node.private, label);
    }
    for (const half of [keys.jwkPublic, keys.spki]) {
      assert.equal(hex(await subtle.exportKey('spki', half)), node.spki, label);
      assert.deepEqual(await subtle.exportKey('jwk', half), node.public, label);
    }
  }
});

test('signatures interoperate with Node', async () => {
  for (const [label, { key, sign }] of Object.entries(CASES)) {
    const keys = await load(label, key);
    assert.equal(await subtle.verify(sign, keys.spki, bytes(NODE[label].signature), data), true, label);
    assert.equal(await subtle.verify(sign, keys.spki, bytes(NODE[label].signature), Buffer.from('other')), false, label);
    const signature = await subtle.sign(sign, keys.pkcs8, data);
    assert.equal(await subtle.verify(sign, keys.jwkPublic, signature, data), true, label);
    if (label === 'RS256') assert.equal(hex(signature), NODE.RS256.signature);
  }
});

test('generated keys carry Node algorithm objects and work', async () => {
  for (const [label, { key, sign }] of Object.entries(CASES)) {
    const made = await subtle.generateKey(key.namedCurve ? key : rsa(key.name, key.hash), false, ['sign', 'verify']);
    const signature = await subtle.sign(sign, made.privateKey, data);
    assert.equal(await subtle.verify(sign, made.publicKey, signature, data), true, label);
    const expected = key.namedCurve ? key : { name: key.name, modulusLength: 2048, publicExponent: exponent, hash: { name: 'SHA-256' } };
    assert.deepEqual(made.privateKey.algorithm, expected, label);
    assert.deepEqual([made.privateKey.usages, made.publicKey.usages, made.publicKey.extractable], [['sign'], ['verify'], true]);
    // Node 22 misspells the second name
    await assert.rejects(subtle.sign(sign, made.publicKey, data), { name: /^InvalidAccess(Error|Exception)$/ });
    await assert.rejects(subtle.exportKey('pkcs8', made.privateKey), { name: /^InvalidAccess(Error|Exception)$/ });
  }
});

test('an EC public key imports and exports raw points', async () => {
  for (const label of ['ES256', 'ES384', 'ES512']) {
    const { key, sign } = CASES[label];
    const keys = await load(label, key);
    const point = await subtle.exportKey('raw', keys.spki);
    const again = await subtle.importKey('raw', point, key, false, ['verify']);
    assert.equal(await subtle.verify(sign, again, bytes(NODE[label].signature), data), true);
  }
});

test('RSA-OAEP decrypts what Node encrypted and its own ciphertexts', async () => {
  const node = NODE['RSA-OAEP'];
  const key = { name: 'RSA-OAEP', hash: 'SHA-1' };
  const mine = await subtle.importKey('jwk', node.private, key, false, ['decrypt']);
  const theirs = await subtle.importKey('spki', bytes(node.spki), key, true, ['encrypt']);
  assert.equal(Buffer.from(await subtle.decrypt({ name: 'RSA-OAEP' }, mine, bytes(node.sealed))).toString(), 'message');
  const label = Buffer.from('label');
  const sealed = await subtle.encrypt({ name: 'RSA-OAEP', label }, theirs, data);
  assert.equal(Buffer.from(await subtle.decrypt({ name: 'RSA-OAEP', label }, mine, sealed)).toString(), 'message');
  await assert.rejects(subtle.decrypt({ name: 'RSA-OAEP' }, mine, sealed), { name: 'OperationError' });
  const made = await subtle.generateKey(rsa('RSA-OAEP', 'SHA-256'), true, ['encrypt', 'decrypt']);
  const box = await subtle.encrypt('RSA-OAEP', made.publicKey, data);
  assert.equal(Buffer.from(await subtle.decrypt('RSA-OAEP', made.privateKey, box)).toString(), 'message');
  assert.equal((await subtle.exportKey('jwk', made.publicKey)).alg, 'RSA-OAEP-256');
});

test('what Node refuses is refused', async () => {
  const load = (format, value, key, usages) => subtle.importKey(format, value, key, false, usages);
  const es = { name: 'ECDSA', namedCurve: 'P-256' };
  const rs = { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' };
  await assert.rejects(load('spki', bytes(NODE.ES384.spki), es, ['verify']), { name: 'DataError' });
  await assert.rejects(load('spki', bytes(NODE.RS256.spki), es, ['verify']), { name: 'DataError' });
  await assert.rejects(load('pkcs8', bytes(NODE.ES256.pkcs8), rs, ['sign']), { name: 'DataError' });
  await assert.rejects(load('jwk', NODE.ES256.public, { ...es, namedCurve: 'P-384' }, ['verify']), { name: 'DataError' });
  await assert.rejects(load('jwk', NODE.RS256.public, { ...rs, hash: 'SHA-512' }, ['verify']), { name: 'DataError' });
  await assert.rejects(load('jwk', NODE.RS256.public, es, ['verify']), { name: 'DataError' });
  await assert.rejects(load('spki', bytes(NODE.ES256.spki), es, ['sign']), { name: 'SyntaxError' });
  await assert.rejects(load('pkcs8', bytes(NODE.ES256.pkcs8), es, []), { name: 'SyntaxError' });
  await assert.rejects(load('raw', new Uint8Array(65), es, ['verify']), { name: 'DataError' });
  await assert.rejects(subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-192' }, true, ['sign']), { name: 'NotSupportedError' });
});

test('keys that are not on their curve are refused', async () => {
  for (const label of ['ES256', 'ES384', 'ES512']) {
    const { key } = CASES[label];
    const spki = bytes(NODE[label].spki);
    const point = Buffer.from(await subtle.exportKey('raw', await subtle.importKey('spki', spki, key, true, ['verify'])));
    point[point.length - 1] ^= 1;
    const moved = Buffer.concat([spki.subarray(0, spki.length - point.length), point]);
    for (const [format, value] of [['raw', point], ['spki', moved], ['spki', spki.subarray(0, spki.length - 1)]]) {
      await assert.rejects(subtle.importKey(format, value, key, true, ['verify']), { name: 'DataError' }, label + format);
    }
    const jwk = NODE[label].public;
    await assert.rejects(subtle.importKey('jwk', { ...jwk, x: jwk.y }, key, true, ['verify']), { name: 'DataError' }, label);
    // another key's point beside this key's d
    const other = await subtle.exportKey('jwk', (await subtle.generateKey(key, true, ['sign', 'verify'])).privateKey);
    await assert.rejects(subtle.importKey('jwk', { ...NODE[label].private, x: other.x, y: other.y }, key, true, ['sign']), { name: 'DataError' }, label);
  }
});

test('digests, salt lengths, labels and HMAC misuse', async () => {
  for (const [key, sign] of [[CASES.ES384.key, { name: 'ECDSA', hash: 'SHA-256' }], [CASES.ES512.key, { name: 'ECDSA', hash: 'SHA-1' }], [rsa('RSASSA-PKCS1-v1_5', 'SHA-1'), { name: 'RSASSA-PKCS1-v1_5' }]]) {
    const made = await subtle.generateKey(key, false, ['sign', 'verify']);
    assert.equal(await subtle.verify(sign, made.publicKey, await subtle.sign(sign, made.privateKey, data), data), true, key.name);
  }
  const pss = await subtle.generateKey(rsa('RSA-PSS', 'SHA-256'), false, ['sign', 'verify']);
  assert.equal((await subtle.sign({ name: 'RSA-PSS', saltLength: 222 }, pss.privateKey, data)).byteLength, 256);
  for (const [saltLength, name] of [[223, 'OperationError'], [4294967295, 'OperationError'], [4294967328, 'TypeError'], [-1, 'TypeError']]) {
    await assert.rejects(subtle.sign({ name: 'RSA-PSS', saltLength }, pss.privateKey, data), { name }, String(saltLength));
    const verified = subtle.verify({ name: 'RSA-PSS', saltLength }, pss.publicKey, new Uint8Array(256), data);
    if (name === 'TypeError') await assert.rejects(verified, { name }, String(saltLength));
    else assert.equal(await verified, false, String(saltLength));
  }
  await assert.rejects(subtle.sign('HMAC', pss.privateKey, data), { name: /^InvalidAccess(Error|Exception)$/ });
});

test('KeyObjects convert to CryptoKeys and back', async () => {
  for (const [type, options, key] of [['ec', { namedCurve: 'prime256v1' }, CASES.ES256.key], ['rsa', { modulusLength: 2048 }, CASES.PS256.key]]) {
    const pair = crypto.generateKeyPairSync(type, options);
    const sign = type === 'ec' ? CASES.ES256.sign : CASES.PS256.sign;
    const mine = pair.privateKey.toCryptoKey(key, false, ['sign']);
    const theirs = pair.publicKey.toCryptoKey(key, true, ['verify']);
    assert.equal(await subtle.verify(sign, theirs, await subtle.sign(sign, mine, data), data), true, type);
    assert.equal(crypto.KeyObject.from(theirs).asymmetricKeyType, type);
    assert.equal(structuredClone(theirs).algorithm.name, key.name);
  }
});

const hexed = (text) => Buffer.from(text || '', 'hex');
const PADDINGS = { pss: 'RSA-PSS', pkcs1: 'RSASSA-PKCS1-v1_5' };
async function decrypts(vector) {
  const key = await subtle.importKey('pkcs8', hexed(vector.pkcs8), { name: 'RSA-OAEP', hash: vector.hash }, false, ['decrypt']);
  const out = await subtle.decrypt({ name: 'RSA-OAEP', label: hexed(vector.label) }, key, hexed(vector.sig));
  return Buffer.from(out).equals(hexed(vector.msg));
}
async function verifies(vector) {
  const ec = vector.kind === 'ecdsa';
  const alg = ec ? { name: 'ECDSA', namedCurve: vector.curve } : { name: PADDINGS[vector.kind], hash: vector.hash };
  const [format, data] = vector.jwk ? ['jwk', vector.jwk] : vector.raw ? ['raw', hexed(vector.raw)] : ['spki', hexed(vector.spki)];
  const key = await subtle.importKey(format, data, alg, true, ['verify']);
  const params = ec ? { name: 'ECDSA', hash: vector.hash } : { name: alg.name, saltLength: vector.salt };
  return subtle.verify(params, key, hexed(vector.sig), hexed(vector.msg));
}

test('published vectors are accepted and rejected as published', async () => {
  for (const vector of VECTORS) {
    const run = vector.kind === 'oaep' ? decrypts : verifies;
    const accepted = await run(vector).catch(() => false);
    assert.equal(accepted, vector.result === 'valid', `${vector.source} #${vector.id}`);
  }
});

test('an algorithm signs only with its own name', async () => {
  const pair = await subtle.generateKey('Ed25519', false, ['sign', 'verify']);
  const signature = await subtle.sign('Ed25519', pair.privateKey, data);
  const oaep = await subtle.generateKey(rsa('RSA-OAEP', 'SHA-256'), false, ['encrypt', 'decrypt']);
  for (const name of ['X25519', 'RSA-OAEP']) {
    const key = name === 'X25519' ? pair : oaep;
    await assert.rejects(subtle.sign({ name }, key.privateKey, data), { name: 'NotSupportedError' }, name);
    await assert.rejects(subtle.verify({ name }, key.publicKey, signature, data), { name: 'NotSupportedError' }, name);
  }
});

test('a public exponent is 32 bits at most', async () => {
  const make = (exponent) => subtle.generateKey({ ...rsa('RSA-PSS', 'SHA-256'), publicExponent: new Uint8Array(exponent) }, true, ['sign', 'verify']);
  for (const exponent of [[1, 0, 0, 0, 3], [1, 0, 0, 0, 1], [1]]) await assert.rejects(make(exponent), { name: 'OperationError' }, String(exponent));
  const { publicExponent } = (await make([0, 0, 0, 0, 1, 0, 1])).publicKey.algorithm;
  assert.equal(Buffer.from(publicExponent).readUIntBE(publicExponent.length - 3, 3), 65537);
});

test('EC points and JWK alg are taken as Node takes them', async () => {
  for (const [label, curve] of [['ES256', 'prime256v1'], ['ES384', 'secp384r1'], ['ES512', 'secp521r1']]) {
    const { key, sign } = CASES[label];
    const spki = await subtle.importKey('spki', bytes(NODE[label].spki), key, true, ['verify']);
    const point = Buffer.from(await subtle.exportKey('raw', spki));
    const x = point.subarray(1, (point.length + 1) / 2);
    const odd = point[point.length - 1] & 1;
    const tagged = (tag, rest) => Buffer.concat([Buffer.from([tag]), rest]);
    for (const form of [tagged(2 + odd, x), tagged(6 + odd, point.subarray(1))]) {
      const imported = await subtle.importKey('raw', form, key, true, ['verify']);
      assert.equal(hex(await subtle.exportKey('spki', imported)), NODE[label].spki, label);
      assert.equal(await subtle.verify(sign, imported, bytes(NODE[label].signature), data), true);
    }
    for (const form of [tagged(5, x), tagged(7 - odd, point.subarray(1)), tagged(3 - odd, x.subarray(1))]) {
      await assert.rejects(subtle.importKey('raw', form, key, true, ['verify']), { name: 'DataError' }, label);
    }
    // the same SPKI around a compact point, its two lengths shortened
    const head = Buffer.from(bytes(NODE[label].spki).subarray(0, bytes(NODE[label].spki).length - point.length));
    const compact = Buffer.concat([head, tagged(5, x)]);
    const shorter = point.length - x.length - 1;
    compact[head.length - 2] -= shorter;
    compact[compact[1] & 0x80 ? 2 : 1] -= shorter;
    await assert.rejects(subtle.importKey('spki', compact, key, true, ['verify']), { name: 'DataError' }, label);
    if (curve === 'prime256v1') assert.throws(() => crypto.createPublicKey({ key: compact, format: 'der', type: 'spki' }));
    for (const alg of ['ES256', 'ES384', 'ES512', 'RS256'].filter((other) => other !== label)) {
      await assert.rejects(subtle.importKey('jwk', { ...NODE[label].public, alg }, key, true, ['verify']), { name: 'DataError' }, label + alg);
    }
    await subtle.importKey('jwk', { ...NODE[label].public, alg: label }, key, true, ['verify']);
  }
});

// Node has no such limit: the key is one it wrote. It applies to public keys and new ones.
limit('RSA keys over 4096 bits are refused by name', async () => {
  const big = require('./rsa-4104.json');
  const key = { name: 'RSA-PSS', hash: 'SHA-256' };
  const named = { name: 'NotSupportedError', message: /over 4096 bits/ };
  await assert.rejects(subtle.importKey('spki', bytes(big.spki), key, true, ['verify']), named);
  await assert.rejects(subtle.importKey('jwk', big.jwk, key, true, ['verify']), named);
  await assert.rejects(subtle.generateKey({ ...rsa('RSA-PSS', 'SHA-256'), modulusLength: 8192 }, true, ['sign', 'verify']), named);
  assert.throws(() => crypto.createPublicKey({ key: bytes(big.spki), format: 'der', type: 'spki' }), /over 4096 bits/);
});

test('a key exports only in the formats of its type, and a missing parameter is a TypeError', async () => {
  const missing = { name: 'TypeError', code: 'ERR_MISSING_OPTION' };
  const make = (key) => subtle.generateKey(key, true, ['sign', 'verify']);
  for (const key of [CASES.ES256.key, rsa('RSA-PSS', 'SHA-256')]) {
    const { privateKey, publicKey } = await make(key);
    await assert.rejects(subtle.exportKey('spki', privateKey), { name: 'InvalidAccessError' });
    await assert.rejects(subtle.exportKey('pkcs8', publicKey), { name: 'InvalidAccessError' });
    // the second is Node 26's
    await assert.rejects(subtle.exportKey('raw', privateKey), { name: /^(NotSupported|InvalidAccess)Error$/ });
  }
  await assert.rejects(make({ name: 'ECDSA' }), missing);
  for (const name of ['hash', 'modulusLength', 'publicExponent']) await assert.rejects(make({ ...rsa('RSA-PSS', 'SHA-256'), [name]: undefined }), missing, name);
  await assert.rejects(subtle.sign('ECDSA', (await make(CASES.ES256.key)).privateKey, data), missing);
  const aes = await subtle.generateKey({ name: 'AES-GCM', length: 256 }, true, ['encrypt']);
  await assert.rejects(subtle.sign('HMAC', aes, data), { name: 'InvalidAccessError' });
});

test('RSA KeyObjects sign over every SHA digest and read and write JWK', () => {
  const { private: jwk, public: publicJwk } = NODE.RS256;
  const privateKey = crypto.createPrivateKey({ key: jwk, format: 'jwk' });
  const publicKey = crypto.createPublicKey({ key: publicJwk, format: 'jwk' });
  const fields = ({ kty, n, e, d, p, q, dp, dq, qi }) => ({ kty, n, e, d, p, q, dp, dq, qi });
  assert.deepEqual(fields(privateKey.export({ format: 'jwk' })), fields(jwk));
  assert.deepEqual(publicKey.export({ format: 'jwk' }), { kty: 'RSA', n: publicJwk.n, e: publicJwk.e });
  assert.equal(crypto.createPublicKey({ key: jwk, format: 'jwk' }).equals(publicKey), true);
  for (const hash of ['sha1', 'sha224', 'RSA-SHA256', 'sha384', 'SHA512']) {
    const signature = crypto.createSign(hash).update(data).sign(privateKey);
    assert.equal(crypto.verify(hash, data, publicKey, signature), true, hash);
    assert.equal(crypto.verify(hash === 'sha1' ? 'sha256' : 'sha1', data, publicKey, signature), false, hash);
  }
  assert.equal(crypto.sign('sha256', data, privateKey).toString('base64'), NODE.RS256.signature);
  for (const wrong of [{ kty: 'RSA', n: publicJwk.n }, { ...jwk, p: jwk.q }]) {
    assert.throws(() => crypto.createPrivateKey({ key: wrong, format: 'jwk' }), { code: 'ERR_CRYPTO_INVALID_JWK' });
  }
});
