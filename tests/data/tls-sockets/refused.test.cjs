// Options that Node has and turbo-test does not: each is refused by name, never ignored.
const assert = require('node:assert/strict');
const tls = require('node:tls');
const https = require('node:https');
const refused = (run, name) => assert.throws(run, { code: 'ERR_TLS_UNSUPPORTED_OPTION', message: new RegExp(name) }, name);

test('contexts', () => {
  for (const name of ['pfx', 'passphrase', 'ciphers', 'sigalgs', 'dhparam', 'ecdhCurve', 'ticketKeys', 'secureOptions', 'clientCertEngine', 'privateKeyEngine', 'privateKeyIdentifier']) {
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
  refused(() => tls.createServer({ requestCert: true }).addContext('a.test', { ca: 'x' }), 'ca');
  assert.throws(() => https.createServer({ ALPNCallback() {} }), { code: 'ERR_HTTPS_UNSUPPORTED_OPTION' });
});
