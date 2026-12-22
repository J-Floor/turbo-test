const test = globalThis.it ?? require('node:test').test;
const assert = require('node:assert/strict');
const https = require('node:https');
// self-signed certificates of a development server, most of them with CA:TRUE (make-certificates.sh)
const CERTIFICATES = require('./certificates.json');

// what a client that names `trusted` in `ca` gets from a server with the certificate `name`
async function ask(name, trusted, options = {}) {
  const key = CERTIFICATES[name === 'otherKey' ? 'secondKey' : 'serverKey'];
  const server = https.createServer({ cert: CERTIFICATES[name], key }, (_, response) => response.end('hello'));
  server.on('tlsClientError', () => {});
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const ca = trusted && trusted.map((one) => CERTIFICATES[one]);
  try {
    return await new Promise((resolve) => {
      const { port } = server.address();
      https.get({ host: '127.0.0.1', servername: 'localhost', port, ca, agent: false, ...options }, (response) => {
        let text = '';
        response.on('data', (chunk) => { text += chunk; });
        response.on('end', () => resolve(text));
      }).on('error', (error) => resolve(error.code));
    });
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}
const UNKNOWN = ['DEPTH_ZERO_SELF_SIGNED_CERT', 'UNABLE_TO_VERIFY_LEAF_SIGNATURE'];

test('a self-signed CA certificate serves a client that names it in ca', async () => {
  for (const name of ['ca', 'usable', 'plain', 'otherKey', 'netscapeServer', 'ownKeyId']) assert.equal(await ask(name, [name]), 'hello', name);
  assert.equal(await ask('ca', ['otherKey'], { rejectUnauthorized: false }), 'hello');
});

test('one that the client does not name is refused, also with the same name and key', async () => {
  for (const [name, trusted] of [['ca', undefined], ['otherKey', ['ca']], ['ca', ['otherKey']], ['renewed', ['ca']], ['sameName', ['sameName']], ['unreadable', ['unreadable']]]) {
    const code = await ask(name, trusted);
    assert.ok(UNKNOWN.includes(code), `${name}: ${code}`);
  }
});

test('one that is named still needs its dates, its host name and its purpose', async () => {
  assert.equal(await ask('expired', ['expired']), 'CERT_HAS_EXPIRED');
  assert.equal(await ask('future', ['future']), 'CERT_NOT_YET_VALID');
  assert.equal(await ask('otherHost', ['otherHost']), 'ERR_TLS_CERT_ALTNAME_INVALID');
  for (const name of ['signOnly', 'clientOnly', 'anyUse', 'netscapeClient', 'netscapeCa']) assert.equal(await ask(name, [name]), 'INVALID_PURPOSE', name);
});
