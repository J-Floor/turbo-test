const test = globalThis.it ?? require('node:test').test;
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { subtle } = crypto.webcrypto;
const bytes = (length, first = 0) => Uint8Array.from({ length }, (_, index) => (index * 7 + first) & 255);
const iv = bytes(16, 3);
const both = ['encrypt', 'decrypt'];
const hex = (data) => Buffer.from(data).toString('hex');

// per mode and key size: the start of the text's SHA-256, and how much each update gave (Node's)
const SUMS = {
  cbc: ['3b4b2a2d', '0,16,16,16,32', '78659937', '0,16,16,16,32', 'c7d2aa32', '0,16,16,16,32'],
  ctr: ['e88b4395', '1,15,16,17,40', 'dede1c0d', '1,15,16,17,40', '55ddaa0f', '1,15,16,17,40'],
  ecb: ['29c09a59', '0,16,16,16,32', '6fe6f743', '0,16,16,16,32', '55183c60', '0,16,16,16,32'],
  gcm: ['39bec9c3', '1,15,16,17,40', 'c765c41b', '1,15,16,17,40', '1fea560f', '1,15,16,17,40'],
};

test('createCipheriv and createDecipheriv: CBC, CTR, ECB and GCM of every key size', () => {
  const sums = { cbc: [], ctr: [], ecb: [], gcm: [] };
  for (const mode of Object.keys(sums)) {
    for (const bits of [128, 192, 256]) {
      const key = bytes(bits / 8), vector = mode === 'ecb' ? null : mode === 'gcm' ? iv.subarray(0, 12) : iv;
      const cipher = crypto.createCipheriv(`aes-${bits}-${mode}`, key, vector);
      const parts = [1, 15, 16, 17, 40].map((length) => cipher.update(bytes(length, length)));
      const text = Buffer.concat([...parts, cipher.final()]);
      sums[mode].push(crypto.createHash('sha256').update(text).digest('hex').slice(0, 8), parts.map((part) => part.length).join());
      const decipher = crypto.createDecipheriv(`aes-${bits}-${mode}`, key, vector);
      if (mode === 'gcm') decipher.setAuthTag(cipher.getAuthTag());
      const plain = Buffer.concat([decipher.update(text.subarray(0, 33)), decipher.update(text.subarray(33)), decipher.final()]);
      assert.equal(hex(plain), hex(Buffer.concat([1, 15, 16, 17, 40].map((length) => bytes(length, length)))));
    }
  }
  assert.deepEqual(sums, SUMS);
});
test('padding, vectors, key lengths and a finished cipher', () => {
  const key = bytes(32);
  const open = (data, padding = true) => { const d = crypto.createDecipheriv('aes-256-cbc', key, iv).setAutoPadding(padding); return Buffer.concat([d.update(data), d.final()]); };
  assert.throws(() => open(bytes(15)), { code: 'ERR_OSSL_WRONG_FINAL_BLOCK_LENGTH' });
  assert.throws(() => open(bytes(16)), { code: 'ERR_OSSL_BAD_DECRYPT' });
  assert.equal(open(bytes(16), false).length, 16);
  assert.throws(() => crypto.createCipheriv('aes-256-cbc', key, bytes(12)), { code: 'ERR_CRYPTO_INVALID_IV' });
  assert.throws(() => crypto.createCipheriv('aes-256-ctr', key, null), { code: 'ERR_CRYPTO_INVALID_IV' });
  assert.throws(() => crypto.createCipheriv('aes-128-ctr', key, iv), { code: 'ERR_CRYPTO_INVALID_KEYLEN' });
  const cipher = crypto.createCipheriv('AES256', crypto.createSecretKey(key), iv);
  assert.equal(cipher.update('abc', 'utf8', 'hex') + cipher.final('hex'), hex(Buffer.concat([crypto.createCipheriv('aes-256-cbc', key, iv).setAutoPadding(false).update(Buffer.concat([Buffer.from('abc'), Buffer.alloc(13, 13)]))])));
  assert.throws(() => cipher.final(), { code: 'ERR_CRYPTO_INVALID_STATE' });
  assert.throws(() => cipher.update('a'), /unsupported state/);
  for (const name of ['aes-128-cbc', 'aes-192-ctr', 'aes-256-ecb', 'aes-128-gcm']) assert.ok(crypto.getCiphers().includes(name));
});
test('a counter carries through all of its bytes', () => {
  const ones = new Uint8Array(16).fill(255);
  const whole = crypto.createCipheriv('aes-128-ctr', bytes(16), ones).update(new Uint8Array(48));
  const parts = crypto.createCipheriv('aes-128-ctr', bytes(16), ones);
  assert.equal(hex(Buffer.concat([parts.update(new Uint8Array(20)), parts.update(new Uint8Array(28))])), hex(whole));
  assert.equal(hex(whole.subarray(16, 32)), hex(crypto.createCipheriv('aes-128-ecb', bytes(16), null).update(new Uint8Array(16))));
});
test('subtle AES-CBC and AES-CTR agree with the ciphers', async () => {
  for (const [name, mode] of [['AES-CBC', 'cbc'], ['AES-CTR', 'ctr']]) {
    for (const length of [0, 5, 16, 33]) {
      const key = await subtle.importKey('raw', bytes(32), name, false, both);
      const params = name === 'AES-CBC' ? { name, iv } : { name, counter: iv, length: 128 };
      const sealed = await subtle.encrypt(params, key, bytes(length));
      const cipher = crypto.createCipheriv(`aes-256-${mode}`, bytes(32), iv);
      assert.equal(hex(sealed), hex(Buffer.concat([cipher.update(bytes(length)), cipher.final()])));
      assert.equal(hex(await subtle.decrypt(params, key, sealed)), hex(bytes(length)));
    }
  }
});
test('an AES-CTR counter of few bits starts again without touching the others', async () => {
  const key = await subtle.importKey('raw', bytes(16), 'AES-CTR', false, both);
  const run = async (counter, length, size) => hex(await subtle.encrypt({ name: 'AES-CTR', counter, length }, key, new Uint8Array(size)));
  const ones = new Uint8Array(16).fill(255);
  const restarted = Uint8Array.from(ones, (byte, index) => (index < 12 ? byte : 0));
  assert.equal(await run(ones, 32, 40), (await run(ones, 32, 16)) + (await run(restarted, 32, 24)));
  await assert.rejects(run(iv, 1, 33), { name: 'OperationError' });
  await assert.rejects(run(iv, 0, 1), { name: 'OperationError' });
  await assert.rejects(run(iv.subarray(1), 64, 1), { name: 'OperationError' });
});
test('subtle AES keys: usages, lengths and mismatches', async () => {
  const key = await subtle.generateKey({ name: 'AES-CBC', length: 192 }, true, both);
  assert.deepEqual({ ...key.algorithm }, { name: 'AES-CBC', length: 192 });
  assert.equal((await subtle.exportKey('raw', key)).byteLength, 24);
  await assert.rejects(subtle.encrypt({ name: 'AES-CTR', counter: iv, length: 64 }, key, iv), { name: 'InvalidAccessError' });
  await assert.rejects(subtle.encrypt({ name: 'AES-CBC', iv: iv.subarray(4) }, key, iv), { name: 'OperationError' });
  await assert.rejects(subtle.decrypt({ name: 'AES-CBC', iv }, key, bytes(20)), { name: 'OperationError' });
  await assert.rejects(subtle.importKey('raw', bytes(5), 'AES-CBC', true, both), { name: 'DataError' });
  await assert.rejects(subtle.importKey('raw', bytes(16), 'AES-CTR', true, []), { name: 'SyntaxError' });
  await assert.rejects(subtle.importKey('raw', bytes(16), 'AES-GCM', true, ['sign']), { name: 'SyntaxError' });
  await assert.rejects(subtle.generateKey({ name: 'AES-CTR', length: 100 }, true, both), { name: 'OperationError' });
});
