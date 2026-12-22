const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { Buffer } = require('node:buffer');

// name: [digest of "abc" (FIPS 180-4, RFC 1321), HMAC of RFC 4231 / RFC 2202 test case 2]
const VECTORS = {
  'md5': ['900150983cd24fb0d6963f7d28e17f72',
    '750c783e6ab0b503eaa86e310a5db738'],
  'sha1': ['a9993e364706816aba3e25717850c26c9cd0d89d',
    'effcdf6ae5eb2fa2d27416d5f184df9c259a7c79'],
  'sha224': ['23097d223405d8228642a477bda255b32aadbce4bda0b3f7e36c9da7',
    'a30e01098bc6dbbf45690f3a7e9e6d0f8bbea2a39e6148008fd05e44'],
  'sha256': ['ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    '5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843'],
  'sha384': ['cb00753f45a35e8bb5a03d699ac65007272c32ab0eded1631a8b605a43ff5bed8086072ba1e7cc2358baeca134c825a7',
    'af45d2e376484031617f78d2b58a6b1b9c7ef464f5a01b47e42ec3736322445e8e2240ca5e69e2c78b3239ecfab21649'],
  'sha512': ['ddaf35a193617abacc417349ae20413112e6fa4e89a97ea20a9eeee64b55d39a2192992a274fc1a836ba3c23a3feebbd454d4423643ce80e2a9ac94fa54ca49f',
    '164b7a7bfcf819e2e395fbe73b56e0a387bd64222e831fd610270cd7ea2505549758bf75c05a994a6d034f65f8f0e6fdcaeab1a34d4a6b4b636e070a38bce737'],
  'sha512-224': ['4634270f707b6a54daae7530460842e20e37ed265ceee9a43e8924aa',
    '4a530b31a79ebcce36916546317c45f247d83241dfb818fd37254bde'],
  'sha512-256': ['53048e2681941ef99b2e29b76b4c7dabe4c2d0c634fc6d46e0e2f13107e7af23',
    '6df7b24630d5ccb2ee335407081a87188c221489768fa2020513b2d593359456'],
  'md5-sha1': ['900150983cd24fb0d6963f7d28e17f72a9993e364706816aba3e25717850c26c9cd0d89d',
    '72bbc5192c8aaa528f4e092f61897b8f46f1125ffaaad9d2ee3d3a71a5ac2383f54ce26e'],
};
// every other name getHashes() lists, by the digest it is a spelling of
const ALIASES = {
  md5: ['RSA-MD5', 'md5WithRSAEncryption', 'ssl3-md5'],
  sha1: ['sha-1', 'RSA-SHA1', 'RSA-SHA1-2', 'sha1WithRSAEncryption', 'ssl3-sha1'],
  sha224: ['sha-224', 'sha2-224', 'RSA-SHA224', 'sha224WithRSAEncryption'],
  sha256: ['sha-256', 'sha2-256', 'RSA-SHA256', 'sha256WithRSAEncryption', 'SHA256'],
  sha384: ['sha-384', 'sha2-384', 'RSA-SHA384', 'sha384WithRSAEncryption'],
  sha512: ['sha-512', 'sha2-512', 'RSA-SHA512', 'sha512WithRSAEncryption', 'Sha512'],
  'sha512-224': ['sha-512/224', 'sha2-512/224', 'RSA-SHA512/224', 'sha512-224WithRSAEncryption'],
  'sha512-256': ['sha-512/256', 'sha2-512/256', 'RSA-SHA512/256', 'sha512-256WithRSAEncryption'],
  'md5-sha1': [],
};
const bytes = Buffer.from('abcdefgh'.repeat(20));
const copy = () => new Uint8Array(bytes).buffer;
// the same 160 bytes as every kind of input
const INPUTS = {
  string: [bytes.toString()], utf8: [bytes.toString(), 'utf8'], 'utf-8': [bytes.toString(), 'utf-8'],
  hex: [bytes.toString('hex'), 'hex'], base64: [bytes.toString('base64'), 'base64'],
  base64url: [bytes.toString('base64url'), 'base64url'], latin1: [bytes.toString(), 'latin1'],
  binary: [bytes.toString(), 'binary'], ascii: [bytes.toString(), 'ascii'],
  ucs2: [bytes.toString('ucs2'), 'ucs2'], utf16le: [bytes.toString('ucs2'), 'utf16le'],
  Buffer: [bytes], Uint8Array: [new Uint8Array(copy())], Int8Array: [new Int8Array(copy())],
  Uint16Array: [new Uint16Array(copy())], Int32Array: [new Int32Array(copy())],
  Float64Array: [new Float64Array(copy())], BigUint64Array: [new BigUint64Array(copy())],
  DataView: [new DataView(copy())], subarray: [new Uint8Array(Buffer.concat([Buffer.from('xx'), bytes, Buffer.from('y')])).subarray(2, 162)],
};
const OUTPUTS = ['hex', 'base64', 'base64url', 'latin1', 'binary', 'ascii', 'utf8', 'ucs2', 'utf16le', 'HEX', 'buffer', undefined];
const shown = (digest, encoding) => (encoding === undefined || encoding === 'buffer' ? digest : digest.toString(encoding));

test('every digest and keyed hash matches its published vector', () => {
  for (const [name, [digest, mac]] of Object.entries(VECTORS)) {
    assert.equal(crypto.createHash(name).update('abc').digest('hex'), digest, name);
    assert.equal(crypto.hash(name, 'abc'), digest, name);
    assert.equal(crypto.createHmac(name, 'Jefe').update('what do ya want for nothing?').digest('hex'), mac, name);
  }
});

test('getHashes() lists every spelling, and each is its digest', () => {
  const listed = crypto.getHashes();
  for (const [name, aliases] of Object.entries(ALIASES)) {
    for (const alias of aliases) {
      assert.equal(crypto.createHash(alias).update('abc').digest('hex'), VECTORS[name][0], alias);
      assert.equal(crypto.createHmac(alias, 'Jefe').update('what do ya want for nothing?').digest('hex'), VECTORS[name][1], alias);
    }
  }
  const all = Object.entries(ALIASES).flatMap(([name, aliases]) => [name, ...aliases]);
  assert.deepEqual(listed.slice().sort(), all.filter((name) => name !== 'SHA256' && name !== 'Sha512').sort());
});

test('every input type and output encoding gives the same digest', () => {
  for (const name of Object.keys(VECTORS)) {
    const digest = crypto.createHash(name).update(bytes).digest();
    const mac = crypto.createHmac(name, 'key').update(bytes).digest();
    for (const [label, input] of Object.entries(INPUTS)) {
      const cell = name + ' ' + label;
      assert.deepEqual(crypto.createHash(name).update(...input).digest(), digest, cell);
      assert.deepEqual(crypto.createHmac(name, 'key').update(...input).digest(), mac, cell);
      if (input.length === 1) assert.deepEqual(crypto.hash(name, input[0], 'buffer'), digest, cell);
    }
    for (const output of OUTPUTS) {
      const cell = name + ' ' + output;
      assert.deepEqual(crypto.createHash(name).update(bytes).digest(output), shown(digest, output), cell);
      assert.deepEqual(crypto.createHmac(name, 'key').update(bytes).digest(output), shown(mac, output), cell);
      assert.deepEqual(crypto.hash(name, bytes, output), shown(digest, output ?? 'hex'), cell);
    }
  }
});

test('keys, several updates and copy()', () => {
  for (const name of Object.keys(VECTORS)) {
    const mac = crypto.createHmac(name, 'secret').update('ab').digest('hex');
    for (const key of [Buffer.from('secret'), new Uint8Array(Buffer.from('secret')), new DataView(new Uint8Array(Buffer.from('secret')).buffer), new Uint8Array(Buffer.from('secret')).buffer]) {
      assert.equal(crypto.createHmac(name, key).update('a').update(new Uint8Array([98])).digest('hex'), mac, name);
    }
    const hash = crypto.createHash(name).update('a');
    const other = hash.copy().update('bc');
    assert.equal(hash.update('b').update('c').digest('hex'), VECTORS[name][0], name);
    assert.equal(other.digest('hex'), VECTORS[name][0], name);
    assert.throws(() => hash.copy(), { code: 'ERR_CRYPTO_HASH_FINALIZED' });
  }
});

test('invalid requests fail as Node fails them', () => {
  assert.throws(() => crypto.createHash('sha513'), /Digest method not supported/);
  assert.throws(() => crypto.createHmac('sha513', 'k'), { code: 'ERR_CRYPTO_INVALID_DIGEST' });
  assert.throws(() => crypto.createHash('sha256').update(new ArrayBuffer(1)), { code: 'ERR_INVALID_ARG_TYPE' });
  assert.throws(() => crypto.createHmac('sha256', 'k').update(new ArrayBuffer(1)), { code: 'ERR_INVALID_ARG_TYPE' });
  assert.throws(() => crypto.hash('sha256', 1), { code: 'ERR_INVALID_ARG_TYPE' });
  assert.throws(() => crypto.hash('sha256', 'a', 'nope'), { code: 'ERR_INVALID_ARG_VALUE' });
  assert.throws(() => crypto.hash('sha256', 'a', 1), { code: 'ERR_INVALID_ARG_TYPE' });
});

test('WebCrypto digests and HMAC over SHA-2', async () => {
  const data = new TextEncoder().encode('what do ya want for nothing?');
  const secret = new TextEncoder().encode('Jefe');
  for (const bits of [1, 256, 384, 512]) {
    const hash = 'SHA-' + bits;
    const name = 'sha' + bits;
    assert.equal(Buffer.from(await crypto.webcrypto.subtle.digest(hash, new TextEncoder().encode('abc'))).toString('hex'), VECTORS[name][0]);
    const key = await crypto.webcrypto.subtle.importKey('raw', secret, { name: 'HMAC', hash }, false, ['sign', 'verify']);
    const signature = await crypto.webcrypto.subtle.sign('HMAC', key, data);
    assert.equal(Buffer.from(signature).toString('hex'), VECTORS[name][1]);
    assert.equal(await crypto.webcrypto.subtle.verify('HMAC', key, signature, data), true);
    const made = await crypto.webcrypto.subtle.generateKey({ name: 'HMAC', hash }, false, ['sign']);
    assert.deepEqual({ ...made.algorithm, hash: made.algorithm.hash.name }, { name: 'HMAC', hash, length: bits > 256 ? 1024 : 512 });
  }
});
