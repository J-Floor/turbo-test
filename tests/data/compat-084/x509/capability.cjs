const assert = require('node:assert/strict');
const { X509Certificate, generateKeyPairSync } = require('node:crypto');
const input = require('./certificates.json');
it('a certificate verifies only with the key that signed it', () => {
  const certificate = new X509Certificate(Buffer.from(input.certificates.matching, 'base64'));
  assert.equal(certificate.verify(certificate.publicKey), true);
  assert.equal(certificate.verify(generateKeyPairSync('rsa', { modulusLength: 2048 }).publicKey), false);
});
