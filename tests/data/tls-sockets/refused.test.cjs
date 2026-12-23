// What differs from Node. Options that turbo-test does not have are refused by name, never ignored.
const assert = require('node:assert/strict');
const tls = require('node:tls');
const https = require('node:https');
const refused = (run, name) => assert.throws(run, { code: 'ERR_TLS_UNSUPPORTED_OPTION', message: new RegExp(name) }, name);

test('contexts', () => {
  for (const name of ['sigalgs', 'dhparam', 'ecdhCurve', 'ticketKeys', 'secureOptions', 'clientCertEngine', 'privateKeyEngine', 'privateKeyIdentifier']) {
    refused(() => tls.createSecureContext({ [name]: 'x' }), name);
    refused(() => tls.connect({ port: 1, [name]: 'x' }), name);
    refused(() => tls.createServer({ [name]: 'x' }), name);
  }
  tls.createSecureContext({ ecdhCurve: 'auto', dhparam: 'auto', secureOptions: 0, honorCipherOrder: true });
});

test('either end', () => {
  for (const name of ['socket', 'session', 'pskCallback', 'requestOCSP']) refused(() => tls.connect({ port: 1, [name]: {} }), name);
  for (const name of ['SNICallback', 'ALPNCallback', 'pskCallback', 'pskIdentityHint']) refused(() => tls.createServer({ [name]: () => {} }), name);
  refused(() => new tls.TLSSocket({}, {}), 'socket');
  assert.throws(() => https.createServer({ ALPNCallback() {} }), { code: 'ERR_TLS_UNSUPPORTED_OPTION' });
});

// (in Node it is an uncaught exception)
test('a check of the server that throws is the error of the connection', async () => {
  const { peerKey: key, 'self.pem': cert } = require('./certificates.json');
  const server = tls.createServer({ key, cert }).on('tlsClientError', () => {});
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  for (const rejectUnauthorized of [true, false]) {
    const socket = tls.connect({ port: server.address().port, host: '127.0.0.1', ca: cert, rejectUnauthorized, checkServerIdentity() { throw new Error('own'); } });
    const error = await new Promise((resolve) => { socket.on('error', resolve); socket.on('secureConnect', () => resolve(null)); });
    assert.equal(error?.message, 'own');
  }
  server.close();
});
