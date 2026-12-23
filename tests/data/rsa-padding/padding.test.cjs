const test = globalThis.it ?? require('node:test').test;
const assert = require('node:assert');
const { constants, createSign, createVerify, generateKeyPairSync, sign, verify } = require('node:crypto');

const data = Buffer.from('signed text');
const padding = constants.RSA_PKCS1_PADDING;

test('an RSA signature takes the PKCS#1 padding by name', () => {
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const signature = sign('sha256', data, { key: privateKey, padding });
  assert.deepEqual(signature, sign('sha256', data, privateKey));
  assert.equal(verify('sha256', data, { key: publicKey, padding }, signature), true);
  assert.equal(verify('sha256', Buffer.from('other text'), { key: publicKey, padding }, signature), false);
  assert.deepEqual(createSign('sha256').update(data).sign({ key: privateKey, padding }), signature);
  assert.equal(createVerify('sha256').update(data).verify({ key: publicKey, padding }, signature), true);
  const pem = privateKey.export({ type: 'pkcs8', format: 'pem' });
  assert.deepEqual(sign('sha256', data, { key: pem, padding }), signature);
});

test('the padding does not count for another kind of key', () => {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const signature = sign('sha256', data, { key: privateKey, padding });
  assert.equal(verify('sha256', data, { key: publicKey, padding }, signature), true);
});
